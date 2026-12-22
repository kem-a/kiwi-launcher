/*
 * SPDX-License-Identifier: GPL-3.0-only
 *
 * Kiwi Launcher: popup with search, category filters, recent apps and the app grid
 * Copyright (C) 2026 Gilson Fonsaca (original author, Compact Launcher)
 * Copyright (C) 2026 Arnis Kemlers
 *
 * Based on Compact Launcher, https://github.com/gilson-fonsaca/compact-launcher
 * Modified by Arnis Kemlers since 2026-07-24, see the git history for details.
 */

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {ensureActorVisibleInScrollView} from 'resource:///org/gnome/shell/misc/animationUtils.js';

const MAX_RECENT_APPS = 20;
const GRID_PADDING = 20;   // px, horizontal padding of .kiwi-launcher-grid
const TILE_PADDING = 8;    // px, vertical padding of .kiwi-launcher-app-icon
const CLOSED_SCALE = 0.88;

// Popup background RGB per theme (as .popup-menu-content in the stock Shell
// theme), combined with the background-opacity setting
const POPUP_COLORS = {
    'dark': '54, 54, 58',
    'light': '250, 250, 251',
    'dark high-contrast': '26, 26, 26',
};

// Popup shadow per theme (as in Superbar). Set inline, as Blur my Shell's
// stylesheet forces "box-shadow: none" on BLUR_CLASS actors.
const POPUP_SHADOWS = {
    'dark': '0 4px 12px 0 rgba(0, 0, 0, 0.22)',
    'light': '0 4px 12px 0 rgba(0, 0, 0, 0.14)',
    'dark high-contrast': 'none',
};

// Scrollbar fade-out in ms, as in GTK (gtkscrolledwindow.c)
const SCROLLBAR_FADE_DELAY = 2000;
const SCROLLBAR_FADE_TIME = 1000;

// Blur my Shell blurs behind actors that carry this class
const BLUR_CLASS = 'bms-popup-blur-target';

// Filter label → freedesktop.org categories. An app may match several filters.
const CATEGORIES = [
    ['Utilities', ['Utility', 'System', 'Settings']],
    ['Productivity & Finance', ['Office', 'Finance', 'WordProcessor', 'Spreadsheet', 'Presentation']],
    ['Developer Tools', ['Development']],
    ['Social', ['InstantMessaging', 'Chat', 'IRCClient', 'Email', 'VideoConference']],
    ['Information & Reading', ['WebBrowser', 'News', 'Documentation', 'Dictionary', 'Education', 'Science', 'Maps']],
    ['Entertainment', ['AudioVideo', 'Audio', 'Video']],
    ['Creativity', ['Graphics', 'AudioVideoEditing']],
    ['Games', ['Game']],
];
const OTHER_CATEGORY = 'Other';

function getFilterLabels(appInfo) {
    const own = (appInfo.get_categories() ?? '').split(';');
    const labels = CATEGORIES
        .filter(([, names]) => names.some(n => own.includes(n)))
        .map(([label]) => label);
    return labels.length > 0 ? labels : [OTHER_CATEGORY];
}

/** Whole-name, case-insensitive match where * stands for any characters. */
function globToRegExp(pattern) {
    const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*');
    return new RegExp(`^${escaped}$`, 'iu');
}

/** Lowercases and strips diacritics, so "sk" matches "Šķ". */
function fold(text) {
    return text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
}

/** One application tile: icon and label. */
const AppIcon = GObject.registerClass(
class KiwiLauncherAppIcon extends St.Button {
    constructor(appInfo, iconSize, cellHeight) {
        super({
            style_class: 'kiwi-launcher-app-icon',
            can_focus: true,
            track_hover: true,
            // The width is set in _fillGrid(), so the columns span the popup
            style: `min-height: ${cellHeight - 2 * TILE_PADDING}px;`,
        });

        this.appInfo = appInfo;
        this.searchName = fold(appInfo.get_name());
        this.filterLabels = getFilterLabels(appInfo);

        const box = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_align: Clutter.ActorAlign.CENTER,
        });
        this.set_child(box);

        box.add_child(new St.Icon({
            gicon: appInfo.get_icon(),
            icon_size: iconSize,
            fallback_icon_name: 'application-x-executable',
            x_align: Clutter.ActorAlign.CENTER,
        }));

        const label = new St.Label({
            text: appInfo.get_name(),
            style_class: 'kiwi-launcher-app-label',
            x_align: Clutter.ActorAlign.CENTER,
        });
        label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        box.add_child(label);
        this.label_actor = label;
    }
});

/**
 * The popup: search field, category filters, recently used apps and a scrollable,
 * alphabetically sorted grid of all installed apps.
 */
export class LauncherPopup {
    constructor(settings, openPreferences) {
        this._settings = settings;
        this._openPreferences = openPreferences;
        this._privacySettings = new Gio.Settings({schema_id: 'org.gnome.desktop.privacy'});
        this._isOpen = false;
        this._appIcons = [];
        this._recentIcons = [];
        this._rows = [];          // visible icons, row by row (keyboard navigation)
        this._category = null;    // selected filter label, null = all
        this._appsLoaded = false;
        this._focusIdleId = 0;
        this._columns = 1;        // this and the tile width are set in _layout()
        this._tileWidth = 0;

        this._buildUI();

        Shell.AppSystem.get_default().connectObject('installed-changed', () => {
            this._appsLoaded = false;
            if (this._isOpen)
                this._loadApps();
        }, this);

        Shell.WindowTracker.get_default().connectObject('notify::focus-app',
            tracker => this._recordRecentApp(tracker.focus_app), this);

        // The overview takes the keyboard focus, so close when it shows. After
        // hiding it restores the previous focus, which may be the closed popup.
        Main.overview.connectObject(
            'showing', () => this.close(),
            'hidden', () => this._queueFocusSync(),
            this);

        // Spacing applies at once, the rest on the next open()
        this._settings.connectObject('changed', (_settings, key) => {
            if (key === 'col-spacing' || key === 'row-spacing')
                this._syncSpacing();
            else if (key !== 'recent-apps')
                this._appsLoaded = false;
        }, this);

        this._loadApps();
    }

    // UI construction

    _buildUI() {
        // Covers all monitors while the popup is open, clicking it closes the popup
        this._overlay = new St.Widget({reactive: true});
        this._overlay.connect('button-press-event', () => {
            this.close();
            return Clutter.EVENT_STOP;
        });

        // Size, position and theme are set in open()
        this._popup = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
            track_hover: true,
            pivot_point: new Graphene.Point({x: 0.5, y: 0.5}),
        });
        // Handled here rather than on the stage, where the overview grabs Escape first
        this._popup.connect('key-press-event', (_popup, event) => this._onKeyPress(event));

        this._buildHeader();
        this._popup.add_child(this._makeSeparator());
        this._buildCategoryStrip();
        this._buildGrid();
    }

    _buildHeader() {
        const header = new St.BoxLayout({
            style_class: 'kiwi-launcher-header',
            x_expand: true,
        });
        this._popup.add_child(header);

        header.add_child(new St.Icon({
            icon_name: 'view-app-grid-symbolic',
            style_class: 'kiwi-launcher-header-icon',
            y_align: Clutter.ActorAlign.CENTER,
        }));

        this._entry = new St.Entry({
            style_class: 'kiwi-launcher-search',
            hint_text: 'Applications',
            can_focus: true,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._entry.clutter_text.connect('text-changed', () => this._refresh());
        this._entry.clutter_text.connect('activate', () => this._launchFirstMatch());
        header.add_child(this._entry);

        const settingsButton = new St.Button({
            style_class: 'kiwi-launcher-more',
            icon_name: 'emblem-system-symbolic',
            accessible_name: 'Settings',
            can_focus: true,
            track_hover: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        settingsButton.connect('clicked', () => {
            this.close();
            this._openPreferences();
        });
        header.add_child(settingsButton);
    }

    _buildCategoryStrip() {
        this._chipScroll = new St.ScrollView({
            style_class: 'kiwi-launcher-chip-scroll',
            enable_mouse_scrolling: false,
            hscrollbar_policy: St.PolicyType.EXTERNAL,
            vscrollbar_policy: St.PolicyType.NEVER,
            reactive: true,
            x_expand: true,
        });
        // Map the vertical wheel to horizontal scrolling
        this._chipScroll.connect('scroll-event', (_actor, event) => {
            let delta = 0;
            switch (event.get_scroll_direction()) {
            case Clutter.ScrollDirection.SMOOTH: {
                const [dx, dy] = event.get_scroll_delta();
                delta = dx + dy;
                break;
            }
            case Clutter.ScrollDirection.UP:
            case Clutter.ScrollDirection.LEFT:
                delta = -1;
                break;
            default:
                delta = 1;
            }
            this._chipScroll.hadjustment.value += delta * 60;
            return Clutter.EVENT_STOP;
        });

        this._chipBox = new St.BoxLayout({style_class: 'kiwi-launcher-chips'});
        // Padding inside a viewport scrolls along, so chips reach the popup edges
        const viewport = new St.BoxLayout();
        viewport.add_child(this._chipBox);
        this._chipScroll.set_child(viewport);
        this._popup.add_child(this._chipScroll);
    }

    _buildGrid() {
        this._scrollView = new St.ScrollView({
            style_class: 'kiwi-launcher-scroll',
            overlay_scrollbars: true,
            hscrollbar_policy: St.PolicyType.NEVER,
            x_expand: true,
            y_expand: true,
        });
        this._popup.add_child(this._scrollView);
        this._setupScrollbarFade();

        this._recentBox = this._makeGrid();
        this._recentSeparator = this._makeSeparator();
        this._gridBox = this._makeGrid();
        this._syncSpacing();
        this._noResults = new St.Label({
            text: 'No results',
            style_class: 'kiwi-launcher-no-results',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            y_expand: true,
            visible: false,
        });

        const viewport = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });
        viewport.add_child(this._recentBox);
        viewport.add_child(this._recentSeparator);
        viewport.add_child(this._gridBox);
        viewport.add_child(this._noResults);
        this._scrollView.set_child(viewport);
    }

    // Same behaviour as GTK overlay scrollbars (Nautilus etc.): shown on pointer
    // motion or scrolling, faded out when idle, kept while the pointer is on it.
    _setupScrollbarFade() {
        const {vadjustment} = this._scrollView;
        const bar = this._scrollView.get_children().find(c => c.adjustment === vadjustment);
        bar.set({opacity: 0, track_hover: true});

        const reveal = () => {
            bar.remove_transition('opacity');
            bar.opacity = 255;
            if (bar.hover)
                return;
            bar.ease({
                opacity: 0,
                delay: SCROLLBAR_FADE_DELAY,
                duration: SCROLLBAR_FADE_TIME,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                animationRequired: true,
            });
        };
        this._scrollView.connect('motion-event', () => {
            reveal();
            return Clutter.EVENT_PROPAGATE;
        });
        vadjustment.connect('notify::value', reveal);
        bar.connect('notify::hover', reveal);
    }

    _makeSeparator() {
        return new St.Widget({
            style_class: 'kiwi-launcher-separator',
            x_expand: true,
        });
    }

    _makeGrid() {
        return new St.Widget({
            style_class: 'kiwi-launcher-grid',
            layout_manager: new Clutter.GridLayout(),
            x_expand: true,
        });
    }

    _syncSpacing() {
        for (const grid of [this._recentBox, this._gridBox]) {
            grid.layout_manager.column_spacing = this._settings.get_int('col-spacing');
            grid.layout_manager.row_spacing = this._settings.get_int('row-spacing');
        }
    }

    // App loading

    _loadApps() {
        this._appIcons.forEach(icon => icon.destroy());

        const hidden = this._settings.get_strv('hidden-apps').map(globToRegExp);
        this._appIcons = Gio.AppInfo.get_all()
            .filter(info => info.should_show() && !hidden.some(re => re.test(info.get_name())))
            .sort((a, b) => a.get_name().localeCompare(b.get_name()))
            .map(info => this._createIcon(info));
        this._appsLoaded = true;
        this._loadCategories();
    }

    _createIcon(info) {
        const icon = new AppIcon(info,
            this._settings.get_int('icon-size'),
            this._settings.get_int('cell-height'));
        // Also emitted for Enter and Space on the focused icon
        icon.connect('clicked', () => this._launchApp(info));
        icon.connect('key-focus-in', () =>
            ensureActorVisibleInScrollView(this._scrollView, icon));
        return icon;
    }

    // One chip per category that has at least one app
    _loadCategories() {
        this._chipBox.destroy_all_children();
        const used = new Set(this._appIcons.flatMap(icon => icon.filterLabels));
        if (!used.has(this._category))
            this._category = null;

        for (const label of [...CATEGORIES.map(([l]) => l), OTHER_CATEGORY]) {
            if (!used.has(label))
                continue;
            const chipLabel = new St.Label({text: label});
            // Overflow the strip instead of shrinking the labels
            chipLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
            const chip = new St.Button({
                style_class: 'kiwi-launcher-chip',
                child: chipLabel,
                label_actor: chipLabel,
                can_focus: true,
                track_hover: true,
            });
            chip.connect('clicked', () =>
                this._setCategory(this._category === label ? null : label));
            chip.connect('key-focus-in', () => {
                const {x1, x2} = chip.get_allocation_box();
                this._chipScroll.hadjustment.clamp_page(x1 - GRID_PADDING, x2 + GRID_PADDING);
            });
            this._chipBox.add_child(chip);
        }
        this._setCategory(this._category);
    }

    _setCategory(category) {
        this._category = category;
        for (const chip of this._chipBox.get_children()) {
            if (chip.child.text === category)
                chip.add_style_pseudo_class('checked');
            else
                chip.remove_style_pseudo_class('checked');
        }
        this._refresh();
    }

    // Recently used apps

    _recordRecentApp(app) {
        if (!app || app.is_window_backed() ||
            !this._privacySettings.get_boolean('remember-app-usage'))
            return;

        const id = app.get_id();
        const ids = this._settings.get_strv('recent-apps');
        if (ids[0] !== id) {
            this._settings.set_strv('recent-apps',
                [id, ...ids.filter(i => i !== id)].slice(0, MAX_RECENT_APPS));
        }
    }

    _loadRecentApps() {
        this._recentIcons.forEach(icon => icon.destroy());
        const byId = new Map(this._appIcons.map(icon => [icon.appInfo.get_id(), icon.appInfo]));
        this._recentIcons = this._settings.get_strv('recent-apps')
            .filter(id => byId.has(id))
            .slice(0, this._columns)
            .map(id => this._createIcon(byId.get(id)));
    }

    _launchApp(appInfo) {
        // Raises the app if it runs, null if it was uninstalled in the meantime
        Shell.AppSystem.get_default().lookup_app(appInfo.get_id())?.activate();
        this.close();
        Main.overview.hide();
    }

    // Filtering

    _isFiltered() {
        return this._entry.text.trim() !== '' || this._category !== null;
    }

    // Shows the apps matching the search text and the selected category
    _refresh() {
        const query = fold(this._entry.text.trim());
        const icons = this._appIcons.filter(icon =>
            icon.searchName.includes(query) &&
            (this._category === null || icon.filterLabels.includes(this._category)));
        // Names starting with the query come first; the sort is stable
        if (query) {
            icons.sort((a, b) =>
                b.searchName.startsWith(query) - a.searchName.startsWith(query));
        }

        const recentIcons = this._isFiltered() ? [] : this._recentIcons;
        this._recentBox.visible = recentIcons.length > 0;
        this._recentSeparator.visible = recentIcons.length > 0;
        this._gridBox.visible = icons.length > 0;
        this._noResults.visible = icons.length === 0;

        this._rows = [
            ...this._fillGrid(this._recentBox, recentIcons),
            ...this._fillGrid(this._gridBox, icons),
        ];
        this._scrollView.vadjustment.value = 0;
    }

    // Attaches the icons to the grid and returns them split into rows
    _fillGrid(grid, icons) {
        const rows = [];
        grid.remove_all_children();
        icons.forEach((icon, i) => {
            const row = Math.floor(i / this._columns);
            icon.set_width(this._tileWidth);
            grid.layout_manager.attach(icon, i % this._columns, row, 1, 1);
            (rows[row] ??= []).push(icon);
        });
        return rows;
    }

    _launchFirstMatch() {
        if (this._isFiltered() && this._rows.length > 0)
            this._launchApp(this._rows[0][0].appInfo);
    }

    // Keyboard navigation

    _onKeyPress(event) {
        const symbol = event.get_key_symbol();

        switch (symbol) {
        case Clutter.KEY_Escape:
            this.close();
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Tab:
        case Clutter.KEY_ISO_Left_Tab: {
            const backward = symbol === Clutter.KEY_ISO_Left_Tab ||
                event.get_state() & Clutter.ModifierType.SHIFT_MASK;
            this._popup.navigate_focus(global.stage.key_focus,
                backward ? St.DirectionType.TAB_BACKWARD : St.DirectionType.TAB_FORWARD, true);
            return Clutter.EVENT_STOP;
        }
        case Clutter.KEY_Up:
            this._moveFocus(St.DirectionType.UP);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Down:
            this._moveFocus(St.DirectionType.DOWN);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Left:
            this._moveFocus(St.DirectionType.LEFT);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Right:
            this._moveFocus(St.DirectionType.RIGHT);
            return Clutter.EVENT_STOP;
        default:
            return this._typeIntoSearch(event);
        }
    }

    // Left and Right run through the grid row by row, Down enters it from above
    _moveFocus(direction) {
        const {UP, DOWN, LEFT, RIGHT} = St.DirectionType;
        const focus = global.stage.key_focus;
        const row = this._rows.findIndex(r => r.includes(focus));
        let target;

        if (row < 0) {
            if (direction === DOWN)
                target = this._rows[0]?.[0];
        } else if (direction === LEFT || direction === RIGHT) {
            const icons = this._rows.flat();
            target = icons[icons.indexOf(focus) + (direction === RIGHT ? 1 : -1)];
        } else {
            const nextRow = this._rows[row + (direction === DOWN ? 1 : -1)];
            const column = this._rows[row].indexOf(focus);
            if (nextRow)
                target = nextRow[Math.min(column, nextRow.length - 1)];
            else if (direction === UP)
                target = this._entry;
        }

        if (target)
            target.grab_key_focus();
        else
            this._popup.navigate_focus(focus, direction, false);
    }

    // Typing while an icon is focused continues in the search field
    _typeIntoSearch(event) {
        const modifiers = Clutter.ModifierType.CONTROL_MASK |
            Clutter.ModifierType.MOD1_MASK | Clutter.ModifierType.SUPER_MASK;
        const char = event.get_key_unicode();
        if (this._entry.contains(global.stage.key_focus) ||
            (event.get_state() & modifiers) || !/^[\p{L}\p{N}\p{P}\p{S}]$/u.test(char))
            return Clutter.EVENT_PROPAGATE;

        this._entry.grab_key_focus();
        this._entry.clutter_text.insert_unichar(char);
        return Clutter.EVENT_STOP;
    }

    _queueFocusSync() {
        this._cancelFocusSync();
        this._focusIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._focusIdleId = 0;
            if (this._isOpen)
                this._entry.grab_key_focus();
            else
                this._releaseFocus();
            return GLib.SOURCE_REMOVE;
        });
    }

    _cancelFocusSync() {
        if (this._focusIdleId)
            GLib.source_remove(this._focusIdleId);
        this._focusIdleId = 0;
    }

    // The stage must not keep focus on an actor that is closed or destroyed
    _releaseFocus() {
        const focus = global.stage.key_focus;
        if (focus && this._popup.contains(focus))
            global.stage.set_key_focus(null);
    }

    // Open / Close

    open() {
        if (this._isOpen)
            return;
        this._isOpen = true;

        if (!this._appsLoaded)
            this._loadApps();

        // The overview search captures all typing while the overview is shown
        Main.overview.hide();

        // A running close animation would remove the popup from the stage
        this._popup.remove_all_transitions();

        this._syncTheme();
        this._layout(Main.layoutManager.currentMonitor);
        this._loadRecentApps();
        this._entry.set_text('');
        this._setCategory(null);
        this._chipScroll.hadjustment.value = 0;

        // Added last, so the popup is above the dock and the overview
        for (const actor of [this._overlay, this._popup]) {
            actor.get_parent()?.remove_child(actor);
            Main.uiGroup.add_child(actor);
        }

        this._popup.set({opacity: 0, scale_x: CLOSED_SCALE, scale_y: CLOSED_SCALE});
        this._popup.ease({
            opacity: 255,
            scale_x: 1,
            scale_y: 1,
            duration: this._settings.get_int('animation-time'),
            // No overshooting mode here: opacity wraps around past 255 and flashes
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });

        this._entry.grab_key_focus();
    }

    _syncTheme() {
        const highContrast = St.Settings.get().high_contrast;
        const theme = highContrast ? 'dark high-contrast' : Main.getStyleVariant();
        const opacity = highContrast ? 100 : this._settings.get_int('background-opacity');
        this._popup.style_class =
            `kiwi-launcher ${theme}${opacity < 100 ? ` ${BLUR_CLASS}` : ''}`;
        this._popup.style =
            `background-color: rgba(${POPUP_COLORS[theme]}, ${opacity / 100}); ` +
            `box-shadow: ${POPUP_SHADOWS[theme]};`;
    }

    // Sets the popup size and position, the column count and the tile width
    _layout(monitor) {
        const width = this._settings.get_int('popup-width');
        const inset = this._settings.get_int('grid-margin-px');
        const topGap = Math.floor(monitor.height * this._settings.get_double('top-fraction'));
        const bottomFraction = this._settings.get_double('bottom-fraction');
        const bottom = Math.floor(monitor.height * (1 - bottomFraction));
        const height = Math.min(this._settings.get_int('popup-height') - inset, bottom - topGap);

        // One column less than fits, so the icons never overflow the popup
        const fitting = Math.floor((width - inset) / this._settings.get_int('cell-width')) - 1;
        const maxColumns = this._settings.get_int('max-cols') || Infinity;
        this._columns = Math.min(maxColumns, Math.max(this._settings.get_int('min-cols'), fitting));

        const spacing = (this._columns - 1) * this._settings.get_int('col-spacing');
        this._tileWidth = Math.floor((width - 2 * GRID_PADDING - spacing) / this._columns);

        // Centred horizontally, with the bottom edge above the dock
        this._popup.set_size(width, height);
        this._popup.set_position(
            monitor.x + Math.floor((monitor.width - width) / 2),
            monitor.y + bottom - height);
        this._overlay.set_size(global.stage.width, global.stage.height);
    }

    close() {
        if (!this._isOpen)
            return;
        this._isOpen = false;
        this._cancelFocusSync();

        this._popup.ease({
            opacity: 0,
            scale_x: CLOSED_SCALE,
            scale_y: CLOSED_SCALE,
            duration: this._settings.get_int('animation-time'),
            mode: Clutter.AnimationMode.EASE_IN_QUAD,
            onComplete: () => Main.uiGroup.remove_child(this._popup),
        });
        // At once, so clicks during the animation reach the desktop
        Main.uiGroup.remove_child(this._overlay);
    }

    toggle() {
        if (this._isOpen)
            this.close();
        else
            this.open();
    }

    destroy() {
        this._cancelFocusSync();
        this._settings.disconnectObject(this);
        Shell.AppSystem.get_default().disconnectObject(this);
        Shell.WindowTracker.get_default().disconnectObject(this);
        Main.overview.disconnectObject(this);
        this._privacySettings = null;

        this._releaseFocus();

        // Icons hidden by a filter have no parent, so the popup does not destroy them
        [...this._appIcons, ...this._recentIcons].forEach(icon => icon.destroy());
        this._popup.destroy();
        this._popup = null;
        this._overlay.destroy();
        this._overlay = null;
    }
}
