/*
 * SPDX-License-Identifier: GPL-3.0-only
 *
 * Kiwi Launcher: launcher button in the dock
 * Copyright (C) 2026 Gilson Fonsaca (original author, Compact Launcher)
 * Copyright (C) 2026 Arnis Kemlers
 *
 * Based on Compact Launcher, https://github.com/gilson-fonsaca/compact-launcher
 * Modified by Arnis Kemlers since 2026-07-24, see the git history for details.
 */

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {DashItemContainer} from 'resource:///org/gnome/shell/ui/dash.js';
import {BaseIcon} from 'resource:///org/gnome/shell/ui/iconGrid.js';
import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';

// Actor name of a Dash to Dock or Ubuntu Dock container, one per monitor
const DOCK_NAME = 'dashtodockContainer';
const DEFAULT_ICON = 'view-app-grid-symbolic';

/**
 * Icon for the dock button.
 *
 * @param {string} value - absolute file path, theme icon name, or empty for the default
 */
function dockGicon(value) {
    if (!value.startsWith('/'))
        return Gio.ThemedIcon.new(value || DEFAULT_ICON);

    // St.Icon shows nothing for a missing file, so check it here
    return GLib.file_test(value, GLib.FileTest.IS_REGULAR)
        ? Gio.FileIcon.new(Gio.File.new_for_path(value))
        : Gio.ThemedIcon.new(DEFAULT_ICON);
}

/** The launcher button in one dash. */
class DockButton {
    constructor(dash, launcher, settings, onDestroy) {
        this._dash = dash;
        this._settings = settings;
        this._injections = new InjectionManager();

        // Same structure as the dock's own icons, so its theming applies
        const icon = new BaseIcon('', {
            setSizeManually: true,
            showLabel: false,
            createIcon: size => new St.Icon({
                gicon: dockGicon(settings.get_string('dock-icon')),
                fallback_icon_name: DEFAULT_ICON,
                icon_size: size,
            }),
        });
        icon.y_align = Clutter.ActorAlign.CENTER;
        icon.setIconSize(dash.iconSize);

        const button = new St.Button({
            style_class: 'show-apps kiwi-launcher-dash-btn',
            can_focus: true,
            track_hover: true,
            child: icon,
        });
        button.connect('clicked', () => launcher.toggle());

        this._item = new DashItemContainer();
        this._item.setChild(button);
        this._item.setLabelText('Applications');
        dash._hookUpLabel(this._item);
        dash.connectObject('icon-size-changed',
            () => icon.setIconSize(dash.iconSize), this._item);

        this._addMenu(button);
        this._attach();

        // Only Dash to Dock can hide its "Show Applications" button. Leave it
        // alone if the dock's own settings hide it already.
        this._hidShowApps = settings.get_boolean('hide-show-apps-button') &&
            !!dash.hideShowAppsButton && dash._showAppsIcon.visible;
        if (this._hidShowApps)
            dash.hideShowAppsButton();

        // Also runs when the dock is destroyed, and our button with it
        this._item.connect('destroy', () => {
            this._injections.clear();
            this._menu.destroy();
            onDestroy();
        });
        this._item.show(false);
    }

    _addMenu(button) {
        this._menu = new PopupMenu.PopupMenu(button, 0.5, St.Side.BOTTOM);
        this._menu.addAction('Open Activities Overview', () => Main.overview.show());
        this._menu.connect('open-state-changed', (_menu, isOpen) =>
            this._dash._itemMenuStateChanged(this._item, isOpen));
        this._menu.actor.hide();
        Main.uiGroup.add_child(this._menu.actor);
        new PopupMenu.PopupMenuManager(button).addMenu(this._menu);

        button.connect('popup-menu', () => this._menu.open());
        button.connect('button-press-event', (_button, event) => {
            if (event.get_button() !== Clutter.BUTTON_SECONDARY)
                return Clutter.EVENT_PROPAGATE;
            this._menu.open();
            return Clutter.EVENT_STOP;
        });
    }

    // Adds the button to the dash and keeps it in its slot. The dash computes child
    // indexes from its apps only, so the button is moved last while the dash works.
    _attach() {
        const dash = this._dash;
        const box = dash._box;
        const moveLast = () => box.set_child_above_sibling(this._item, null);

        box.add_child(this._item);
        this.place();

        for (const method of ['insert_child_at_index', 'set_child_at_index']) {
            this._injections.overrideMethod(box, method, original => (child, index) => {
                moveLast();
                original.call(box, child, index);
                this.place();
            });
        }
        this._injections.overrideMethod(dash, 'acceptDrop', original => (...args) => {
            moveLast();
            const accepted = original.apply(dash, args);
            this.place();
            return accepted;
        });
        box.connectObject('child-removed', (_box, child) => {
            if (child !== this._item)
                this.place();
        }, this._item);
    }

    place() {
        const box = this._dash._box;
        const position = this._settings.get_string('dock-position');
        let appsBefore = 0;
        if (position === 'right')
            appsBefore = Infinity;
        else if (position === 'custom')
            appsBefore = this._settings.get_int('dock-slot') - 1;

        if (appsBefore === 0) {
            box.set_child_below_sibling(this._item, null);
        } else {
            const apps = box.get_children()
                .filter(c => c.child?._delegate?.app && !c.animatingOut);
            box.set_child_above_sibling(this._item, apps[appsBefore - 1] ?? null);
        }
    }

    destroy() {
        if (this._hidShowApps)
            this._dash.showShowAppsButton();

        // Cancels the dash's pending timeout to show our label
        this._item.child.hover = false;
        this._item.destroy();
    }
}

/**
 * Keeps one launcher button in every dock: the Shell's own dash and, with Dash to
 * Dock or Ubuntu Dock, the dock of each monitor.
 */
export class DockButtons {
    constructor(launcher, settings) {
        this._launcher = launcher;
        this._settings = settings;
        this._buttons = new Map();   // dash → DockButton
        this._syncId = 0;

        // The dock may load after us, and is rebuilt when its settings or monitors change
        Main.uiGroup.connectObject(
            'child-added', (_group, actor) => {
                if (actor.name === DOCK_NAME)
                    this._queueSync();
            },
            // The Shell exits without disabling extensions, and no dash is left then
            'destroy', () => this.destroy(),
            this);
        this._sync();
    }

    // Lets the dock finish what it is doing first
    _queueSync() {
        if (this._syncId)
            GLib.source_remove(this._syncId);
        this._syncId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._syncId = 0;
            this._sync();
            return GLib.SOURCE_REMOVE;
        });
    }

    _sync() {
        const dockDashes = Main.uiGroup.get_children()
            .filter(actor => actor.name === DOCK_NAME && actor.dash)
            .map(dock => dock.dash);

        for (const dash of new Set([Main.overview.dash, ...dockDashes])) {
            if (this._buttons.has(dash))
                continue;
            this._buttons.set(dash, new DockButton(dash, this._launcher, this._settings, () => {
                this._buttons.delete(dash);
                this._queueSync();
            }));
        }
    }

    place() {
        for (const button of this._buttons.values())
            button.place();
    }

    destroy() {
        Main.uiGroup.disconnectObject(this);
        for (const button of this._buttons.values())
            button.destroy();

        // Last, as destroying a button queues a sync
        if (this._syncId)
            GLib.source_remove(this._syncId);
        this._syncId = 0;
    }
}
