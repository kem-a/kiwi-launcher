/*
 * SPDX-License-Identifier: GPL-3.0-only
 *
 * Kiwi Launcher: extension entry point
 * Copyright (C) 2026 Gilson Fonsaca (original author, Compact Launcher)
 * Copyright (C) 2026 Arnis Kemlers
 *
 * Based on Compact Launcher, https://github.com/gilson-fonsaca/compact-launcher
 * Modified by Arnis Kemlers since 2026-07-24, see the git history for details.
 */

import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {DockButtons} from './src/dockButtons.js';
import {LauncherPopup} from './src/launcherPopup.js';

export default class KiwiLauncherExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._launcher = new LauncherPopup(this._settings, () => this._showPreferences());
        this._syncDockButtons();

        this._settings.connectObject(
            'changed::show-dock-icon', () => this._syncDockButtons(),
            'changed::dock-icon', () => this._syncDockButtons(),
            'changed::hide-show-apps-button', () => this._syncDockButtons(),
            'changed::dock-position', () => this._dockButtons?.place(),
            'changed::dock-slot', () => this._dockButtons?.place(),
            this);

        // Empty by default, set in the preferences
        Main.wm.addKeybinding(
            'toggle-launcher',
            this._settings,
            Meta.KeyBindingFlags.NONE,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW,
            () => this._launcher.toggle());
    }

    disable() {
        Main.wm.removeKeybinding('toggle-launcher');

        this._settings.disconnectObject(this);
        this._settings = null;

        this._dockButtons?.destroy();
        this._dockButtons = null;

        this._launcher.destroy();
        this._launcher = null;
    }

    // The Shell allows one extension settings window at a time and does not raise it
    _showPreferences() {
        const prefsWindow = global.display.get_tab_list(Meta.TabList.NORMAL_ALL, null)
            .find(w => w.get_wm_class() === 'org.gnome.Shell.Extensions');
        if (prefsWindow)
            Main.activateWindow(prefsWindow);
        else
            this.openPreferences();
    }

    _syncDockButtons() {
        this._dockButtons?.destroy();
        this._dockButtons = this._settings.get_boolean('show-dock-icon')
            ? new DockButtons(this._launcher, this._settings)
            : null;
    }
}
