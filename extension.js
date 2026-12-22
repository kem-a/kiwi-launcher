/**
 * Compact Launcher – GNOME Shell Extension
 *
 * Opens a floating popup with a search bar, category filters, recently used
 * apps and a scrollable icon grid of all installed applications.
 *
 * Compatible with GNOME Shell 47+, Wayland, dark/light themes.
 * Settings are managed via GSettings (see prefs.js and the schemas/ folder).
 */

import St from 'gi://St';
import Shell from 'gi://Shell';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Pango from 'gi://Pango';
import Meta from 'gi://Meta';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {DashItemContainer} from 'resource:///org/gnome/shell/ui/dash.js';
import {BaseIcon} from 'resource:///org/gnome/shell/ui/iconGrid.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {ensureActorVisibleInScrollView} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

// ── Default values (used only when GSettings is unavailable) ─────────────────
// All these values are now stored in GSettings and editable via the
// preferences window.  The constants below are kept solely as documentation.
//
//   animation-time         = 180   ms
//   icon-size              = 64    px
//   cell-width             = 104   px
//   cell-height            = 104   px
//   col-spacing            = 0     px
//   row-spacing            = 0     px
//   popup-width            = 960   px
//   popup-height           = 864   px
//   grid-margin-px         = 20    px
//   top-fraction           = 0.12
//   bottom-fraction        = 0.12
//   min-cols               = 4
//   max-cols               = 0     (0 = automatic)

// ── Helpers ───────────────────────────────────────────────────────────────────

const DEFAULT_DOCK_ICON = 'view-app-grid-symbolic';

/** Icon for the dock button: absolute file path, theme icon name, or default. */
function _dockGicon(value) {
    if (value.startsWith('/')) {
        // St.Icon shows nothing for a missing file, so check it here.
        if (GLib.file_test(value, GLib.FileTest.IS_REGULAR))
            return Gio.FileIcon.new(Gio.File.new_for_path(value));
        value = '';
    }
    return Gio.ThemedIcon.new(value || DEFAULT_DOCK_ICON);
}

/**
 * Returns true if `name` matches the glob `pattern` (case-insensitive).
 * Only `*` is treated as a wildcard (matches any sequence of characters).
 * Exact comparison is used when the pattern contains no `*`.
 */
function _matchesGlob(name, pattern) {
    const p = pattern.trim();
    if (!p) return false;
    if (!p.includes('*'))
        return name.toLowerCase() === p.toLowerCase();
    // Escape all regex special chars except *, then replace * with .*
    const reStr = p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
    try {
        return new RegExp(`^${reStr}$`, 'i').test(name);
    } catch (_e) {
        return false;
    }
}

/** Lowercases and strips diacritics, so "sk" matches "Šķ". */
function _fold(text) {
    return text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
}

// ── Categories ────────────────────────────────────────────────────────────────

const MAX_RECENT_APPS = 20;
const GRID_PADDING = 20;   // px, horizontal padding of .compact-launcher-grid
const TILE_PADDING = 8;    // px, vertical padding of .compact-launcher-app-icon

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

function _getFilterLabels(appInfo) {
    const own = (appInfo.get_categories() ?? '').split(';');
    const labels = CATEGORIES
        .filter(([, names]) => names.some(n => own.includes(n)))
        .map(([label]) => label);
    return labels.length > 0 ? labels : [OTHER_CATEGORY];
}

// ── AppIcon ───────────────────────────────────────────────────────────────────

/**
 * One application tile: icon + label.
 */
const AppIcon = GObject.registerClass(
class CompactLauncherAppIcon extends St.Button {

    // appInfo   : Gio.AppInfo (GDesktopAppInfo)
    // iconSize  : px – image size from GSettings 'icon-size'
    // cellHeight: px – tile height from GSettings 'cell-height'
    _init(appInfo, iconSize, cellHeight) {
        super._init({
            style_class: 'compact-launcher-app-icon',
            can_focus: true,
            reactive: true,
            track_hover: true,
            // Width is set in _fillGrid() so the columns span the popup.
            style: `min-height: ${cellHeight - 2 * TILE_PADDING}px;`,
        });

        this.appInfo = appInfo;

        const box = new St.BoxLayout({
            x_align: Clutter.ActorAlign.CENTER,
        });
        // Works on 47-51: St 'vertical' was removed in 51, 'orientation' added in 48
        box.layout_manager.orientation = Clutter.Orientation.VERTICAL;
        this.set_child(box);

        // ── Icon ──────────────────────────────────────────────────────────────
        const iconBin = new St.Bin({x_align: Clutter.ActorAlign.CENTER});
        const icon = new St.Icon({
            gicon: appInfo.get_icon() ?? null,
            icon_size: iconSize,
            fallback_icon_name: 'application-x-executable',
        });
        iconBin.set_child(icon);
        box.add_child(iconBin);

        // ── Label ─────────────────────────────────────────────────────────────
        const label = new St.Label({
            text: appInfo.get_name() || appInfo.get_id() || '',
            style_class: 'compact-launcher-app-label',
            x_align: Clutter.ActorAlign.CENTER,
        });
        label.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
        box.add_child(label);
        this.label_actor = label;
    }
});

// ── CompactLauncherPopup ──────────────────────────────────────────────────────

/**
 * The main popup: search bar, category filters, recently used apps and a
 * scrollable, alphabetically sorted grid of all installed apps.
 */
class CompactLauncherPopup {

    constructor(settings, openPreferences) {
        this._settings          = settings;
        this._openPreferences   = openPreferences;
        this._privacySettings   = new Gio.Settings({schema_id: 'org.gnome.desktop.privacy'});
        this._isOpen            = false;
        this._appIcons          = [];
        this._recentIcons       = [];
        this._rows              = [];     // visible icons, row by row (keyboard navigation)
        this._category          = null;   // selected filter label, null = all
        this._appsLoaded        = false;
        this._openTimeoutId     = null;
        this._focusIdleId       = null;
        this._currentAppsPerRow = 6;   // default; recalculated on open()
        this._tileWidth         = 0;   // recalculated on open()

        this._buildUI();

        // Reload the grid whenever apps are installed or uninstalled.
        const appSystem = Shell.AppSystem.get_default();
        appSystem.connectObject('installed-changed', () => {
            this._appsLoaded = false;
            this._loadApps();
            if (this._isOpen) this._refresh();
        }, this);

        Shell.WindowTracker.get_default().connectObject('notify::focus-app',
            tracker => this._recordRecentApp(tracker.focus_app), this);

        // The overview takes the keyboard focus, so close when it shows. After
        // hiding it restores the previous focus, which may be the closed popup.
        Main.overview.connectObject(
            'showing', () => this.close(),
            'hidden', () => {
                if (this._focusIdleId) return;
                this._focusIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                    this._focusIdleId = null;
                    if (this._isOpen) this._entry.grab_key_focus();
                    else              this._releaseFocus();
                    return GLib.SOURCE_REMOVE;
                });
            }, this);

        // React to settings changes: update spacing immediately and force
        // a full icon rebuild on next open() for size-related changes.
        this._settings.connectObject('changed', (_s, key) => {
            if (key === 'col-spacing')
                this._recentBox.layout_manager.column_spacing =
                    this._gridBox.layout_manager.column_spacing = this._settings.get_int('col-spacing');
            else if (key === 'row-spacing')
                this._gridBox.layout_manager.row_spacing = this._settings.get_int('row-spacing');
            else if (key !== 'recent-apps')
                this._appsLoaded = false;  // force rebuild on next open()
        }, this);

        // Gio.AppInfo.get_all() is ready immediately — no timing issues.
        this._loadApps();
    }

    // ── UI construction ───────────────────────────────────────────────────────

    _buildUI() {
        // Transparent full-screen overlay – clicking it closes the popup.
        // Starts non-reactive; made reactive with a 150 ms delay after open()
        // so the click that triggered open() cannot immediately close it.
        this._overlay = new St.Widget({
            reactive: false,
        });
        this._overlay.connectObject('button-press-event', () => {
            this.close();
            return Clutter.EVENT_STOP;
        }, this);

        // ── Popup box ─────────────────────────────────────────────────────────
        this._popup = new St.BoxLayout({
            style_class: 'compact-launcher',
            reactive: true,
            track_hover: true,
            pivot_point: new Graphene.Point({x: 0.5, y: 0.5}),
            // size set dynamically in open() based on monitor size
        });
        this._popup.layout_manager.orientation = Clutter.Orientation.VERTICAL;
        // Handled here rather than on the stage, where the overview grabs Escape first
        this._popup.connectObject('key-press-event', this._onKeyPress.bind(this), this);
        // Tab and Shift+Tab move through all controls
        global.focus_manager.add_group(this._popup);

        this._buildHeader();
        this._popup.add_child(this._makeSeparator());
        this._buildCategoryStrip();

        // ── Scroll view ───────────────────────────────────────────────────────
        this._scrollView = new St.ScrollView({
            style_class: 'compact-launcher-scroll',
            enable_mouse_scrolling: true,
            overlay_scrollbars: true,
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            x_expand: true,
            y_expand: true,
        });
        this._popup.add_child(this._scrollView);
        this._setupScrollbarFade();

        // ── Recently used row + grid ──────────────────────────────────────────
        this._recentBox = this._makeGrid();
        this._recentSeparator = this._makeSeparator();
        this._gridBox = this._makeGrid();
        this._noResults = new St.Label({
            text: 'No results',
            style_class: 'compact-launcher-no-results',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            y_expand: true,
            visible: false,
        });

        // St.ScrollView requires a StScrollable direct child; St.BoxLayout qualifies.
        this._gridViewport = new St.BoxLayout({
            x_expand: true,
        });
        this._gridViewport.layout_manager.orientation = Clutter.Orientation.VERTICAL;
        this._gridViewport.add_child(this._recentBox);
        this._gridViewport.add_child(this._recentSeparator);
        this._gridViewport.add_child(this._gridBox);
        this._gridViewport.add_child(this._noResults);
        this._scrollView.set_child(this._gridViewport);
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
            style_class: 'compact-launcher-separator',
            x_expand: true,
        });
    }

    _makeGrid() {
        return new St.Widget({
            style_class: 'compact-launcher-grid',
            layout_manager: new Clutter.GridLayout({
                orientation: Clutter.Orientation.HORIZONTAL,
                column_spacing: this._settings.get_int('col-spacing'),
                row_spacing:    this._settings.get_int('row-spacing'),
            }),
            x_expand: true,
        });
    }

    _buildHeader() {
        const header = new St.BoxLayout({
            style_class: 'compact-launcher-header',
            x_expand: true,
        });
        header.add_child(new St.Icon({
            icon_name: 'view-app-grid-symbolic',
            style_class: 'compact-launcher-header-icon',
            y_align: Clutter.ActorAlign.CENTER,
        }));

        this._entry = new St.Entry({
            style_class: 'compact-launcher-search',
            hint_text: 'Applications',
            can_focus: true,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._entry.clutter_text.connectObject(
            'text-changed', () => this._refresh(),
            'activate', () => this._launchFirstMatch(),
            this);
        header.add_child(this._entry);

        const moreButton = new St.Button({
            style_class: 'compact-launcher-more',
            icon_name: 'emblem-system-symbolic',
            accessible_name: 'Settings',
            can_focus: true,
            track_hover: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        moreButton.connect('clicked', () => {
            this.close();
            this._openPreferences();
        });
        header.add_child(moreButton);
        this._popup.add_child(header);
    }

    _buildCategoryStrip() {
        this._chipScroll = new St.ScrollView({
            style_class: 'compact-launcher-chip-scroll',
            enable_mouse_scrolling: false,
            hscrollbar_policy: St.PolicyType.EXTERNAL,
            vscrollbar_policy: St.PolicyType.NEVER,
            reactive: true,
            x_expand: true,
        });
        // Map the vertical wheel to horizontal scrolling.
        this._chipScroll.connect('scroll-event', (_a, event) => {
            const adjustment = this._chipScroll.hadjustment;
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
            adjustment.value += delta * 60;
            return Clutter.EVENT_STOP;
        });

        this._chipBox = new St.BoxLayout({style_class: 'compact-launcher-chips'});
        // Padding inside a viewport scrolls along, so chips reach the popup edges
        const chipViewport = new St.BoxLayout();
        chipViewport.add_child(this._chipBox);
        this._chipScroll.set_child(chipViewport);
        this._popup.add_child(this._chipScroll);
    }

    // ── App loading ───────────────────────────────────────────────────────────

    _destroyAppIcons() {
        for (const icon of this._appIcons) {
            icon.disconnectObject(this);
            icon.destroy();
        }
        this._appIcons = [];
    }

    _loadApps() {
        this._destroyAppIcons();

        try {
            // Gio.AppInfo.get_all() returns GDesktopAppInfo objects directly —
            // no Shell.AppSystem timing issues, names/icons are always available.
            const raw = Gio.AppInfo.get_all();
            console.debug(`[CompactLauncher] Gio.AppInfo.get_all() = ${raw.length} apps`);

            const hiddenPatterns = this._settings.get_strv('hidden-apps')
                .map(p => p.trim()).filter(p => p.length > 0);

            const apps = raw
                .filter(info => {
                    try {
                        if (!info.should_show()) return false;
                        if (hiddenPatterns.length > 0) {
                            const name = info.get_name() ?? '';
                            if (hiddenPatterns.some(p => _matchesGlob(name, p)))
                                return false;
                        }
                        return true;
                    } catch (_e) {
                        return false;
                    }
                })
                .sort((a, b) =>
                    (a.get_name() ?? '').localeCompare(b.get_name() ?? ''));

            console.debug(`[CompactLauncher] after filter: ${apps.length} apps`);
            this._appsLoaded = true;

            this._appIcons = apps.map(info => this._createIcon(info));
            this._loadCategories();
        } catch (e) {
            console.error(`[CompactLauncher] _loadApps error: ${e}`);
        }
    }

    _createIcon(info) {
        const icon = new AppIcon(info,
            this._settings.get_int('icon-size'),
            this._settings.get_int('cell-height'));
        icon.searchName = _fold(info.get_name() ?? '');
        icon.filterLabels = _getFilterLabels(info);
        // Also emitted for Enter and Space on the focused icon
        icon.connectObject(
            'clicked', () => this._launchApp(info),
            'key-focus-in', () => ensureActorVisibleInScrollView(this._scrollView, icon),
            this);
        return icon;
    }

    // One chip per category that has at least one app
    _loadCategories() {
        this._chipBox.destroy_all_children();
        const used = new Set(this._appIcons.flatMap(icon => icon.filterLabels));
        if (!used.has(this._category))
            this._category = null;

        for (const label of [...CATEGORIES.map(([l]) => l), OTHER_CATEGORY]) {
            if (!used.has(label)) continue;
            const chipLabel = new St.Label({text: label});
            // Overflow the strip instead of shrinking the labels
            chipLabel.clutter_text.set_ellipsize(Pango.EllipsizeMode.NONE);
            const chip = new St.Button({
                style_class: 'compact-launcher-chip',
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
            if (chip.child.text === category) chip.add_style_pseudo_class('checked');
            else                         chip.remove_style_pseudo_class('checked');
        }
        this._refresh();
    }

    // ── Recently used apps ────────────────────────────────────────────────────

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
        // Not all of them are children of _recentBox while a filter is active
        this._recentIcons.forEach(icon => icon.destroy());
        const byId = new Map(this._appIcons.map(icon => [icon.appInfo.get_id(), icon.appInfo]));
        this._recentIcons = this._settings.get_strv('recent-apps')
            .filter(id => byId.has(id))
            .slice(0, this._currentAppsPerRow)
            .map(id => this._createIcon(byId.get(id)));
    }

    _launchApp(appInfo) {
        const shellApp = Shell.AppSystem.get_default().lookup_app(appInfo.get_id());
        if (shellApp && shellApp.get_state() !== Shell.AppState.STOPPED)
            shellApp.activate();
        else
            appInfo.launch([], null);

        this.close();
        if (Main.overview.visible)
            Main.overview.hide();
    }

    // Shows the apps matching the search text and the selected category
    _refresh() {
        const query = _fold(this._entry.get_text().trim());
        const filtered = query !== '' || this._category !== null;

        const icons = this._appIcons.filter(icon =>
            icon.searchName.includes(query) &&
            (this._category === null || icon.filterLabels.includes(this._category)));
        // Names starting with the query come first; the sort is stable.
        if (query) {
            icons.sort((a, b) =>
                b.searchName.startsWith(query) - a.searchName.startsWith(query));
        }

        const showRecent = !filtered && this._recentIcons.length > 0;
        this._recentBox.visible = showRecent;
        this._recentSeparator.visible = showRecent;
        this._gridBox.visible = icons.length > 0;
        this._noResults.visible = icons.length === 0;

        this._rows = [
            ...this._fillGrid(this._recentBox, showRecent ? this._recentIcons : []),
            ...this._fillGrid(this._gridBox, icons),
        ];
        this._scrollView.vadjustment.value = 0;
    }

    // Attaches the icons to the grid and returns them split into rows
    _fillGrid(grid, icons) {
        const cols = this._currentAppsPerRow;
        const rows = [];
        grid.remove_all_children();
        icons.forEach((icon, i) => {
            const row = Math.floor(i / cols);
            icon.set_width(this._tileWidth);
            grid.layout_manager.attach(icon, i % cols, row, 1, 1);
            (rows[row] ??= []).push(icon);
        });
        return rows;
    }

    _launchFirstMatch() {
        const filtered = this._entry.get_text().trim() !== '' || this._category !== null;
        if (filtered && this._rows.length > 0)
            this._launchApp(this._rows[0][0].appInfo);
    }

    // ── Keyboard navigation ───────────────────────────────────────────────────

    _moveFocus(symbol) {
        const focus = global.stage.key_focus;
        const row = this._rows.findIndex(r => r.includes(focus));

        // Not on an icon yet: only Down enters the grid
        if (row < 0) {
            if (symbol === Clutter.KEY_Down && this._rows.length > 0)
                this._rows[0][0].grab_key_focus();
            return;
        }

        if (symbol === Clutter.KEY_Left || symbol === Clutter.KEY_Right) {
            const icons = this._rows.flat();
            const next = icons[icons.indexOf(focus) + (symbol === Clutter.KEY_Right ? 1 : -1)];
            if (next) next.grab_key_focus();
        } else if (symbol === Clutter.KEY_Up && row === 0) {
            this._entry.grab_key_focus();
        } else {
            const target = this._rows[row + (symbol === Clutter.KEY_Down ? 1 : -1)];
            const col = this._rows[row].indexOf(focus);
            if (target) target[Math.min(col, target.length - 1)].grab_key_focus();
        }
    }

    _onKeyPress(_popup, event) {
        const sym = event.get_key_symbol();

        switch (sym) {
        case Clutter.KEY_Escape:
            this.close();
            return Clutter.EVENT_STOP;

        case Clutter.KEY_Right:
        case Clutter.KEY_Left:
        case Clutter.KEY_Down:
        case Clutter.KEY_Up:
            this._moveFocus(sym);
            return Clutter.EVENT_STOP;

        default:
            return this._typeIntoSearch(event);
        }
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

    // ── Open / Close ──────────────────────────────────────────────────────────

    open() {
        if (this._isOpen) return;

        // Belt-and-suspenders: load apps if still empty (e.g. signal never fired)
        if (!this._appsLoaded || this._appIcons.length === 0)
            this._loadApps();

        this._isOpen = true;

        // The overview search captures all typing while the overview is shown
        if (Main.overview.visible)
            Main.overview.hide();

        // Stop any in-flight close animation so its onComplete does not remove
        // the popup from the stage after we just re-added it.
        this._popup.remove_all_transitions();

        // Use the monitor under the current pointer position
        let monitor;
        try {
            const [px, py] = global.get_pointer();
            monitor = Main.layoutManager.monitors.find(
                m => px >= m.x && px < m.x + m.width &&
                     py >= m.y && py < m.y + m.height)
                ?? Main.layoutManager.primaryMonitor;
        } catch (_e) {
            monitor = Main.layoutManager.primaryMonitor;
        }

        // ── Layout parameters — all read from GSettings ───────────────────────
        const popupW      = this._settings.get_int('popup-width');
        const popupH      = this._settings.get_int('popup-height');
        const MARGIN_PX   = this._settings.get_int('grid-margin-px');
        const TOP_FRAC    = this._settings.get_double('top-fraction');
        const BOTTOM_FRAC = this._settings.get_double('bottom-fraction');
        const MIN_COLS    = this._settings.get_int('min-cols');
        const MAX_COLS    = this._settings.get_int('max-cols');
        const CELL_WIDTH  = this._settings.get_int('cell-width');
        // ─────────────────────────────────────────────────────────────────────

        // Maximum height before hitting the bottom safety gap.
        const availableH = Math.floor(monitor.height * (1 - TOP_FRAC - BOTTOM_FRAC));
        // popupMaxH: whichever is smaller — the configured pixel height or the
        // available space between the top position and the bottom margin.
        const popupMaxH = Math.min(popupH - MARGIN_PX, availableH);

        // Column count uses the grid area (popup minus inset) so icons never
        // overflow the popup border.
        // The result is always reduced by 1 extra column as a safety buffer.
        // When MAX_COLS = 0 the upper cap is skipped (fully automatic).
        const gridW      = popupW - MARGIN_PX;
        const rawCols    = Math.max(MIN_COLS, Math.floor(gridW / CELL_WIDTH) - 1);
        const appsPerRow = MAX_COLS > 0 ? Math.min(MAX_COLS, rawCols) : rawCols;

        console.debug(`[CompactLauncher] open() monitor=${monitor.index} popupW=${popupW} gridW=${gridW} appsPerRow=${appsPerRow} popupMaxH=${popupMaxH}`);

        try {
            const highContrast = St.Settings.get().high_contrast;
            const theme = highContrast ? 'dark high-contrast' : Main.getStyleVariant();
            const opacity = highContrast ? 100 : this._settings.get_int('background-opacity');
            this._popup.style_class =
                `compact-launcher ${theme}${opacity < 100 ? ` ${BLUR_CLASS}` : ''}`;
            this._popup.set_style(
                `background-color: rgba(${POPUP_COLORS[theme]}, ${opacity / 100}); ` +
                `box-shadow: ${POPUP_SHADOWS[theme]};`);
            this._popup.set_size(popupW, popupMaxH);

            const colSpacing = this._settings.get_int('col-spacing');
            this._currentAppsPerRow = appsPerRow;
            this._tileWidth = Math.floor(
                (popupW - 2 * GRID_PADDING - (appsPerRow - 1) * colSpacing) / appsPerRow);

            this._loadRecentApps();
            this._entry.set_text('');
            this._setCategory(null);
            this._chipScroll.hadjustment.value = 0;
        } catch (e) {
            console.error(`[CompactLauncher] open() layout error: ${e}`);
        }

        // Cover the entire stage (all monitors) so a click on any monitor
        // — including secondary monitors — dismisses the popup.
        this._overlay.set_size(global.stage.width, global.stage.height);
        this._overlay.set_position(0, 0);
        this._overlay.set_reactive(false); // activated after 150 ms delay

        if (!this._overlay.get_parent())
            Main.uiGroup.add_child(this._overlay);
        if (!this._popup.get_parent())
            Main.uiGroup.add_child(this._popup);

        // Raise to top so the popup appears above the dock and overview
        Main.uiGroup.set_child_above_sibling(this._overlay, null);
        Main.uiGroup.set_child_above_sibling(this._popup, null);

        // Horizontal: centred on the monitor.
        // Vertical: anchor the popup BOTTOM at the BOTTOM_FRAC line (near the dock).
        // TOP_FRAC acts as a minimum top gap: if the popup would extend above it
        //   (e.g. it is taller than the available space), clamp it downward.
        const bottomEdgeY = monitor.y + Math.floor(monitor.height * (1 - BOTTOM_FRAC));
        const popupTopY   = Math.max(
            monitor.y + Math.floor(monitor.height * TOP_FRAC),
            bottomEdgeY - popupMaxH
        );
        this._popup.set_position(
            monitor.x + Math.floor((monitor.width - popupW) / 2),
            popupTopY
        );

        // ── Animate in ────────────────────────────────────────────────────────
        this._popup.set_opacity(0);
        this._popup.set_scale(0.88, 0.88);
        this._popup.ease({
            opacity: 255,
            scale_x: 1.0,
            scale_y: 1.0,
            duration: this._settings.get_int('animation-time'),
            // No overshooting mode here: opacity wraps around past 255 and flashes
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });

        if (this._openTimeoutId) {
            GLib.source_remove(this._openTimeoutId);
            this._openTimeoutId = null;
        }

        // Enable overlay click-to-close only after 150 ms so the button-press
        // that triggered open() cannot bubble through and close it instantly.
        this._openTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 150, () => {
            if (this._isOpen) this._overlay.set_reactive(true);
            this._openTimeoutId = null;
            return GLib.SOURCE_REMOVE;
        });

        this._entry.grab_key_focus();
    }

    close() {
        if (!this._isOpen) return;
        this._isOpen = false;

        if (this._openTimeoutId) {
            GLib.source_remove(this._openTimeoutId);
            this._openTimeoutId = null;
        }

        if (this._focusIdleId) {
            GLib.source_remove(this._focusIdleId);
            this._focusIdleId = null;
        }

        // Disable overlay so it cannot fire a second close during the animation
        this._overlay.set_reactive(false);

        // ── Animate out ───────────────────────────────────────────────────────
        const animTime = this._settings.get_int('animation-time');
        this._popup.ease({
            opacity: 0,
            scale_x: 0.88,
            scale_y: 0.88,
            duration: animTime,
            mode: Clutter.AnimationMode.EASE_IN_QUAD,
            onComplete: () => {
                if (!this._isOpen) {
                    this._popup.get_parent()?.remove_child(this._popup);
                    this._overlay.get_parent()?.remove_child(this._overlay);
                }
            },
        });
    }

    // The stage must not keep focus on an actor that is closed or destroyed
    _releaseFocus() {
        const focus = global.stage.key_focus;
        if (focus && this._popup.contains(focus))
            global.stage.set_key_focus(null);
    }

    toggle() {
        console.debug(`[CompactLauncher] toggle() isOpen=${this._isOpen}`);
        if (this._isOpen) this.close();
        else              this.open();
    }

    destroy() {
        if (this._openTimeoutId) {
            GLib.source_remove(this._openTimeoutId);
            this._openTimeoutId = null;
        }
        if (this._focusIdleId) {
            GLib.source_remove(this._focusIdleId);
            this._focusIdleId = null;
        }
        this._settings.disconnectObject(this);
        Shell.AppSystem.get_default().disconnectObject(this);
        Shell.WindowTracker.get_default().disconnectObject(this);
        Main.overview.disconnectObject(this);
        this._privacySettings = null;

        // Disconnect icon signals before the grid is torn down
        this._destroyAppIcons();

        // Disconnect signals on top-level widgets before destroying them
        this._overlay.disconnectObject(this);
        this._popup.disconnectObject(this);
        this._releaseFocus();
        global.focus_manager.remove_group(this._popup);

        this._popup.remove_all_transitions();
        this._popup.get_parent()?.remove_child(this._popup);
        this._overlay.get_parent()?.remove_child(this._overlay);

        // Destroy widget tree innermost-first to avoid double-destroy
        this._gridBox.destroy();
        this._gridBox = null;
        this._recentIcons.forEach(icon => icon.destroy());
        this._recentIcons = [];
        this._recentBox.destroy();
        this._recentBox = null;
        this._rows = [];
        this._gridViewport.destroy();
        this._gridViewport = null;
        this._scrollView.destroy();
        this._scrollView = null;
        this._entry.clutter_text.disconnectObject(this);
        this._popup.destroy();
        this._popup = null;
        this._entry = null;
        this._chipScroll = null;
        this._chipBox = null;
        this._recentSeparator = null;
        this._noResults = null;
        this._overlay.destroy();
        this._overlay = null;
    }
}

// ── PanelLauncherButton ───────────────────────────────────────────────────────

/**
 * A button in the GNOME top panel — always visible, always works.
 */
class PanelLauncherButton {

    constructor(launcher) {
        this._launcher  = launcher;
        this._button = new St.Button({
            style_class: 'panel-button compact-launcher-panel-btn',
            reactive: true,
            can_focus: true,
            track_hover: true,
            child: new St.Icon({
                icon_name: 'view-app-grid-symbolic',
                style_class: 'system-status-icon',
            }),
        });
        this._button.connectObject('clicked', () => this._launcher.toggle(), this);
    }

    addToPanel() {
        Main.panel._leftBox.insert_child_at_index(this._button, 0);
    }

    destroy() {
        this._button.disconnectObject(this);
        this._button.get_parent()?.remove_child(this._button);
        this._button.destroy();
        this._button = null;
    }
}

// ── DashLauncherButton ────────────────────────────────────────────────────────

/**
 * Injects a launcher button into every visible Ubuntu dock (one per monitor).
 *
 * Ubuntu's Dash to Dock intercepts button events on its container.  We work
 * around this with a stage-level 'captured-event' handler that fires before
 * any actor gets the event.
 *
 * Multi-monitor support: we use a dynamic import of ubuntu-dock's exported
 * dockManager to iterate over all DockDash instances and insert one button
 * per monitor's dock.
 */
class DashLauncherButton {

    constructor(launcher, settings) {
        this._launcher      = launcher;
        this._settings      = settings;
        this._containers    = [];    // one DashItemContainer per dock
        this._dashes        = [];    // parallel array: the DockDash for each container
        this._addedBoxes    = new Set(); // tracks boxes we already inserted into
        this._retryTimerIds = [];
        this._tooltip       = null;
        this._tooltipTimer  = 0;
        this._captureInstalled = false;
        this._contextMenu   = null;
        this._menuManager   = null;
        this._destroyed     = false;

        // Docks can disappear while no monitor is connected
        Main.layoutManager.connectObject('monitors-changed', () => this._queueInsert(), this);
    }

    // ── Build one dock icon button ────────────────────────────────────────────

    // Same structure as the dock's own icons, so its theming applies.
    _makeButton(dash) {
        const btn = new St.Button({
            style_class: 'show-apps compact-launcher-dash-btn',
            can_focus: true,
            reactive: true,
            track_hover: true,
        });

        const icon = new BaseIcon('', {
            setSizeManually: true,
            showLabel: false,
            createIcon: size => new St.Icon({
                gicon: _dockGicon(this._settings.get_string('dock-icon')),
                fallback_icon_name: DEFAULT_DOCK_ICON,
                icon_size: size,
            }),
        });
        icon.y_align = Clutter.ActorAlign.CENTER;
        icon.setIconSize(dash.iconSize);
        dash.connectObject('icon-size-changed', () => icon.setIconSize(dash.iconSize), btn);
        btn.set_child(icon);

        // Primary handler: fires directly on the button before the dock sees it.
        // The captured-event below is a belt-and-suspenders fallback.
        btn.connectObject('button-press-event', (_a, ev) => {
            if (ev.get_button() === 1) {
                console.debug('[CompactLauncher] dock btn direct press');
                this._launcher.toggle();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        }, this);

        btn.connectObject('notify::hover', () => {
            if (btn.hover) this._showTooltip(btn);
            else           this._hideTooltip();
        }, this);

        const item = new DashItemContainer();
        item.setChild(btn);
        item.show(false);
        return item;
    }

    _setupContextMenu(anchor) {
        this._contextMenu = new PopupMenu.PopupMenu(anchor, 0.5, St.Side.BOTTOM);
        this._menuManager = new PopupMenu.PopupMenuManager(anchor);
        this._menuManager.addMenu(this._contextMenu);
        this._contextMenu.addAction('Open Activities Overview', () => {
            this._contextMenu.close();
            Main.overview.show();
        });
        Main.uiGroup.add_child(this._contextMenu.actor);
        this._contextMenu.actor.hide();
    }

    _destroyContextMenu() {
        if (this._menuManager) {
            this._menuManager.removeMenu(this._contextMenu);
            this._menuManager = null;
        }
        if (this._contextMenu) {
            this._contextMenu.destroy();
            this._contextMenu = null;
        }
    }

    // ── Tooltip ───────────────────────────────────────────────────────────────

    _showTooltip(anchor) {
        if (!this._tooltip) {
            this._tooltip = new St.Label({
                text: 'Applications',
                style_class: 'dash-label',
            });
            Main.layoutManager.uiGroup.add_child(this._tooltip);
        }
        this._tooltip.show();

        if (this._tooltipTimer) GLib.source_remove(this._tooltipTimer);
        this._tooltipTimer = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._tooltipTimer = 0;
            if (!this._tooltip || !anchor) return GLib.SOURCE_REMOVE;
            const [bx, by] = anchor.get_transformed_position();
            const bw = anchor.width;
            const tw = this._tooltip.width;
            this._tooltip.set_position(
                Math.floor(bx + (bw - tw) / 2),
                Math.floor(by - this._tooltip.height - 6)
            );
            return GLib.SOURCE_REMOVE;
        });
    }

    _hideTooltip() {
        if (this._tooltipTimer) {
            GLib.source_remove(this._tooltipTimer);
            this._tooltipTimer = 0;
        }
        this._tooltip?.hide();
    }

    // ── Dock discovery & insertion ────────────────────────────────────────────

    addToDash() {
        // First attempt — some docks may not be ready yet at login
        this._insertIntoNewDocks();

        this._clearRetryTimers();

        // Retry after ubuntu-dock finishes setting up all monitor docks
        // (typically < 3 s after the shell finishes initialising)
        const delays = [2000, 5000];
        delays.forEach(ms => {
            const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
                this._retryTimerIds = this._retryTimerIds.filter(tId => tId !== id);
                if (!this._destroyed) this._insertIntoNewDocks();
                return GLib.SOURCE_REMOVE;
            });
            this._retryTimerIds.push(id);
        });
    }

    // The replacement dock does not exist yet when the old one goes away.
    _queueInsert() {
        this._clearRetryTimers();
        const id = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._retryTimerIds = [];
            this.addToDash();
            return GLib.SOURCE_REMOVE;
        });
        this._retryTimerIds.push(id);
    }

    // The dock was destroyed, and our button with it: forget both, then re-add.
    _onButtonDestroyed(box, dash, btn) {
        this._containers = this._containers.filter(b => b !== btn);
        this._dashes     = this._dashes.filter(d => d !== dash);
        this._addedBoxes.delete(box);
        this._hideTooltip();
        if (this._contextMenu?.sourceActor === btn)
            this._destroyContextMenu();
        this._queueInsert();
    }

    _clearRetryTimers() {
        if (this._retryTimerIds && this._retryTimerIds.length > 0) {
            for (const id of this._retryTimerIds) {
                GLib.source_remove(id);
            }
            this._retryTimerIds = [];
        }
    }

    _insertIntoNewDocks() {
        this._findDockEntries()
            .then(entries => {
                if (this._destroyed) return;

                let addedNew = false;
                entries.forEach(({box, dash}, idx) => {
                    if (this._addedBoxes.has(box)) return;

                    const btn = this._makeButton(dash);
                    if (!this._contextMenu) this._setupContextMenu(btn);
                    try {
                        this._attachButton(box, dash, btn);
                        this._containers.push(btn);
                        this._dashes.push(dash);
                        this._addedBoxes.add(box);
                        btn.connectObject('destroy',
                            () => this._onButtonDestroyed(box, dash, btn), this);
                        addedNew = true;
                        console.debug(`[CompactLauncher] button inserted in dock ${idx}`);

                        // Optionally hide the dock's built-in "Show Applications" button
                        if (this._settings.get_boolean('hide-show-apps-button'))
                            dash?.hideShowAppsButton?.();
                    } catch (e) {
                        console.error(`[CompactLauncher] insert failed dock ${idx} — ${e}`);
                        btn.destroy();
                    }
                });

                if (addedNew && !this._captureInstalled) {
                    global.stage.connectObject('captured-event', this._onCapturedEvent.bind(this), this);
                    this._captureInstalled = true;
                    console.debug('[CompactLauncher] captured-event handler installed');
                }
            })
            .catch(e => console.error(`[CompactLauncher] _insertIntoNewDocks error: ${e}`));
    }

    /**
     * Adds btn to the dock and keeps it in its slot. The dock computes child
     * indexes from its apps only, so btn is moved last while the dock works.
     */
    _attachButton(box, dash, btn) {
        const proto = Clutter.Actor.prototype;
        const moveLast = () => box.set_child_above_sibling(btn, null);

        box.add_child(btn);
        this._placeButton(btn);

        for (const method of ['insert_child_at_index', 'set_child_at_index']) {
            box[method] = (child, index) => {
                moveLast();
                proto[method].call(box, child, index);
                this._placeButton(btn);
            };
        }
        box.connectObject('child-removed', (_box, child) => {
            if (child !== btn) this._placeButton(btn);
        }, btn);

        const acceptDrop = dash.acceptDrop;
        dash.acceptDrop = (...args) => {
            moveLast();
            const accepted = acceptDrop.apply(dash, args);
            this._placeButton(btn);
            return accepted;
        };
    }

    _placeButton(btn) {
        const box  = btn.get_parent();
        const apps = box.get_children().filter(c => c.child?._delegate?.app && !c.animatingOut);

        const position = this._settings.get_string('dock-position');
        let appsBefore = 0;
        if (position === 'right')
            appsBefore = Infinity;
        else if (position === 'custom')
            appsBefore = this._settings.get_int('dock-slot') - 1;

        // set_child_at_index(btn, -1) does nothing when btn is the first child
        if (appsBefore === 0)
            box.set_child_below_sibling(btn, null);
        else
            box.set_child_above_sibling(btn, apps[appsBefore - 1] ?? null);
    }

    placeButtons() {
        for (const btn of this._containers)
            this._placeButton(btn);
    }

    async _findDockEntries() {
        const entries = [];

        try {
            const dockExt = Main.extensionManager.lookup('ubuntu-dock@ubuntu.com');
            if (dockExt && dockExt.stateObj) {
                const dm = dockExt.stateObj.dockManager ?? dockExt.stateObj._dockManager;
                if (dm?._allDocks?.length) {
                    for (const dock of dm._allDocks) {
                        const dash = dock.dash;
                        const box  = dash?._box;
                        if (box) entries.push({box, dash});
                    }
                    console.debug(`[CompactLauncher] found ${entries.length} ubuntu-dock entries`);
                }
            }
        } catch (e) {
            console.error(`[CompactLauncher] ubuntu-dock check failed: ${e}`);
        }

        // Fallback: GNOME's built-in dash
        if (entries.length === 0) {
            const dash = Main.overview?.dash;
            const box  = dash?._box ?? dash?._dashContainer?._box;
            if (box) entries.push({box, dash});
        }

        return entries;
    }

    // Stage-level capture: fires before any actor sees the event.
    // Uses a parent-walk instead of contains() for maximum reliability.
    _onCapturedEvent(_stage, event) {
        if (event.type() !== Clutter.EventType.BUTTON_PRESS)
            return Clutter.EVENT_PROPAGATE;

        const mouseBtn = event.get_button();
        if (mouseBtn !== 1 && mouseBtn !== 3)
            return Clutter.EVENT_PROPAGATE;

        try {
            // Walk up the actor tree from the hit actor to find one of ours
            let actor = event.get_source();
            while (actor) {
                if (this._containers.includes(actor)) {
                    console.debug(`[CompactLauncher] captured btn${mouseBtn} on dock icon`);
                    if (mouseBtn === 1) {
                        this._launcher.toggle();
                        return Clutter.EVENT_STOP;
                    }
                    if (mouseBtn === 3 && this._contextMenu) {
                        this._contextMenu.toggle();
                        return Clutter.EVENT_STOP;
                    }
                    return Clutter.EVENT_PROPAGATE;
                }
                actor = actor.get_parent?.() ?? null;
            }
        } catch (e) {
            console.error(`[CompactLauncher] captured-event error: ${e}`);
        }

        return Clutter.EVENT_PROPAGATE;
    }

    destroy() {
        this._destroyed = true;
        Main.layoutManager.disconnectObject(this);
        this._clearRetryTimers();

        // Drop the overrides from _attachButton()
        for (const box of this._addedBoxes) {
            delete box.insert_child_at_index;
            delete box.set_child_at_index;
        }
        for (const dash of this._dashes)
            delete dash.acceptDrop;
        this._addedBoxes.clear();

        // Restore the stock "Show Applications" button on every dock
        // (only needed if we hid it; showShowAppsButton is safe to call regardless)
        for (const dash of this._dashes) {
            try { dash?.showShowAppsButton?.(); } catch (_e) {}
        }
        this._dashes = [];

        if (this._captureInstalled) {
            global.stage.disconnectObject(this);
            this._captureInstalled = false;
        }

        this._hideTooltip();
        if (this._tooltip) {
            this._tooltip.get_parent()?.remove_child(this._tooltip);
            this._tooltip.destroy();
            this._tooltip = null;
        }

        this._destroyContextMenu();

        for (const btn of this._containers) {
            btn.disconnectObject(this);
            btn.child.disconnectObject(this);
            try { btn.get_parent()?.remove_child(btn); } catch (_e) {}
            btn.destroy();
        }
        this._containers = [];
    }
}

// ── Extension entry point ─────────────────────────────────────────────────────

export default class CompactLauncherExtension extends Extension {

    enable() {
        const settings = this.getSettings();
        this._settings = settings;

        this._launcher = new CompactLauncherPopup(settings, () => this._showPreferences());
        this._syncDashButton();
        settings.connectObject(
            'changed::show-dock-icon', () => this._syncDashButton(),
            'changed::dock-icon', () => this._syncDashButton(),
            'changed::dock-position', () => this._dashButton?.placeButtons(),
            'changed::dock-slot', () => this._dashButton?.placeButtons(),
            this);

        // Global keyboard shortcut (empty by default; set via preferences).
        Main.wm.addKeybinding(
            'toggle-launcher',
            settings,
            Meta.KeyBindingFlags.NONE,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW,
            () => this._launcher.toggle()
        );
    }

    // The Shell allows one extension settings window at a time and does not raise it
    _showPreferences() {
        const prefsWindow = global.display.get_tab_list(Meta.TabList.NORMAL_ALL, null)
            .find(w => w.get_wm_class() === 'org.gnome.Shell.Extensions');
        if (prefsWindow) Main.activateWindow(prefsWindow);
        else             this.openPreferences();
    }

    _syncDashButton() {
        this._dashButton?.destroy();
        this._dashButton = null;

        if (this._settings.get_boolean('show-dock-icon')) {
            this._dashButton = new DashLauncherButton(this._launcher, this._settings);
            this._dashButton.addToDash();
        }
    }

    disable() {
        Main.wm.removeKeybinding('toggle-launcher');

        this._settings?.disconnectObject(this);
        this._settings = null;

        this._dashButton?.destroy();
        this._dashButton = null;

        this._launcher?.destroy();
        this._launcher = null;
    }
}
