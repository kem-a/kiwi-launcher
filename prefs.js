/*
 * SPDX-License-Identifier: GPL-3.0-only
 *
 * Kiwi Launcher: preferences window
 * Copyright (C) 2026 Gilson Fonsaca (original author, Compact Launcher)
 * Copyright (C) 2026 Arnis Kemlers
 *
 * Based on Compact Launcher, https://github.com/gilson-fonsaca/compact-launcher
 * Modified by Arnis Kemlers since 2026-07-24, see the git history for details.
 */

import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences, gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const UPSTREAM_URL = 'https://github.com/gilson-fonsaca/compact-launcher';

export default class KiwiLauncherPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        this._window = window;
        this._settings = this.getSettings();

        window.title = this.metadata.name;
        window.set_default_size(510, 710);
        window.set_search_enabled(true);

        const cssProvider = new Gtk.CssProvider();
        cssProvider.load_from_path(GLib.build_filenamev([this.path, 'prefs.css']));
        Gtk.StyleContext.add_provider_for_display(
            window.get_display(), cssProvider, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);

        // The process outlives this window and hosts other extensions' windows
        this._handlers = [];
        window.connect('close-request', () => {
            this._handlers.forEach(id => this._settings.disconnect(id));
            Gtk.StyleContext.remove_provider_for_display(window.get_display(), cssProvider);
            this._handlers = null;
            this._settings = null;
            this._window = null;
        });

        window.add(this._createAboutPage());
        window.add(this._createDockPage());
        window.add(this._createLayoutPage());
        window.add(this._createOptionsPage());
    }

    // About page

    _createAboutPage() {
        const {url, 'version-name': versionName, version} = this.metadata;
        const page = new Adw.PreferencesPage({
            title: _('About'),
            icon_name: 'help-about-symbolic',
        });

        const header = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 12,
            halign: Gtk.Align.CENTER,
        });
        header.append(new Gtk.Picture({
            file: this.dir.resolve_relative_path('icons/kiwi-launcher.svg'),
            width_request: 128,
            height_request: 128,
            content_fit: Gtk.ContentFit.CONTAIN,
            halign: Gtk.Align.CENTER,
        }));
        header.append(new Gtk.Label({
            label: this.metadata.name,
            css_classes: ['title-1'],
        }));
        header.append(new Gtk.Label({label: 'Arnis Kemlers (kem-a)'}));
        header.append(new Gtk.Label({
            label: _('Based on Compact Launcher by Gilson Fonsaca'),
            css_classes: ['dim-label', 'caption'],
        }));

        // extensions.gnome.org adds the numeric version on upload
        const versionButton = new Gtk.Button({
            label: version ? `${versionName} (${version})` : versionName,
            halign: Gtk.Align.CENTER,
            tooltip_text: _('Change log'),
            css_classes: ['pill', 'kiwi-launcher-version-button'],
        });
        versionButton.connect('clicked', () =>
            this._openUri(`${url}/releases/tag/v${versionName}`));
        header.append(versionButton);

        const headerGroup = new Adw.PreferencesGroup();
        headerGroup.add(header);
        page.add(headerGroup);

        // Links on the left, donations on the right
        const links = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 12,
            hexpand: true,
        });
        links.append(this._createCard(this._createLinkRow(_('Website'), url)));
        links.append(this._createCard(this._createLinkRow(_('Report an Issue'), `${url}/issues`)));

        const legalRow = new Adw.ActionRow({title: _('Legal'), activatable: true});
        legalRow.add_suffix(new Gtk.Image({icon_name: 'go-next-symbolic'}));
        legalRow.connect('activated', () => this._showLegalDialog());
        links.append(this._createCard(
            this._createLinkRow(_('Credits'), `${url}#credits`),
            legalRow));

        const donations = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 24,
            valign: Gtk.Align.CENTER,
            hexpand: true,
        });
        const qrButton = new Gtk.Button({
            child: new Gtk.Image({gicon: this._getIcon('qrcode-symbolic'), pixel_size: 128}),
            halign: Gtk.Align.CENTER,
            tooltip_text: 'Ko-fi',
            css_classes: ['flat'],
        });
        qrButton.connect('clicked', () => this._openUri('https://ko-fi.com/arnisk'));
        donations.append(qrButton);

        const sponsorContent = new Gtk.Box({spacing: 8});
        sponsorContent.append(new Gtk.Image({gicon: this._getIcon('github-symbolic')}));
        sponsorContent.append(new Gtk.Label({label: _('Support Me ♡')}));
        const sponsorButton = new Gtk.Button({
            child: sponsorContent,
            halign: Gtk.Align.CENTER,
            tooltip_text: _('Become a sponsor on GitHub'),
            css_classes: ['pill', 'kiwi-launcher-sponsor-button'],
        });
        sponsorButton.connect('clicked', () => this._openUri('https://github.com/sponsors/kem-a'));
        donations.append(sponsorButton);

        const columns = new Gtk.Box({
            spacing: 24,
            margin_top: 8,
            margin_bottom: 16,
            homogeneous: true,
        });
        columns.append(links);
        columns.append(donations);
        const columnsGroup = new Adw.PreferencesGroup();
        columnsGroup.add(columns);
        page.add(columnsGroup);

        // Stack the columns in a narrow window
        const breakpoint = new Adw.Breakpoint({
            condition: Adw.BreakpointCondition.parse('max-width: 500sp'),
        });
        breakpoint.add_setter(columns, 'orientation', Gtk.Orientation.VERTICAL);
        breakpoint.add_setter(columns, 'homogeneous', false);
        this._window.add_breakpoint(breakpoint);

        return page;
    }

    _showLegalDialog() {
        const page = new Adw.PreferencesPage();

        const licenseGroup = new Adw.PreferencesGroup({
            title: _('License'),
            description: _('Kiwi Launcher is free and open source software. It comes with absolutely no warranty.'),
        });
        licenseGroup.add(this._createLinkRow(
            _('GNU General Public License v3.0'), `${this.metadata.url}/blob/main/LICENSE`));
        page.add(licenseGroup);

        page.add(new Adw.PreferencesGroup({
            title: _('Copyright'),
            description: '© 2026 Gilson Fonsaca (Compact Launcher)\n© 2026 Arnis Kemlers',
        }));

        const originGroup = new Adw.PreferencesGroup({
            title: _('Original Project'),
            description: _('Kiwi Launcher is a modified version of Compact Launcher, created by Gilson Fonsaca.'),
        });
        originGroup.add(this._createLinkRow('Compact Launcher', UPSTREAM_URL));
        page.add(originGroup);

        const toolbarView = new Adw.ToolbarView({content: page});
        toolbarView.add_top_bar(new Adw.HeaderBar());
        new Adw.Dialog({
            title: _('Legal'),
            content_width: 420,
            content_height: 560,
            presentation_mode: Adw.DialogPresentationMode.BOTTOM_SHEET,
            child: toolbarView,
        }).present(this._window);
    }

    // Settings pages

    _createDockPage() {
        const page = new Adw.PreferencesPage({
            title: _('Dock'),
            icon_name: 'view-app-grid-symbolic',
        });
        const group = new Adw.PreferencesGroup({
            title: _('Dock'),
            description: _('Works with Dash to Dock, Ubuntu Dock and the GNOME dash'),
        });
        page.add(group);

        const dockRow = new Adw.ExpanderRow({
            title: _('Show Dock Icon'),
            subtitle: _('When off, open the launcher with the keyboard shortcut'),
            show_enable_switch: true,
        });
        this._bind('show-dock-icon', dockRow, 'enable-expansion');
        group.add(dockRow);

        dockRow.add_row(this._createIconRow());

        const positions = ['left', 'right', 'custom'];
        const positionRow = new Adw.ComboRow({
            title: _('Position'),
            model: Gtk.StringList.new([_('First'), _('Last'), _('Custom')]),
        });
        positionRow.connect('notify::selected', () =>
            this._settings.set_string('dock-position', positions[positionRow.selected]));
        dockRow.add_row(positionRow);

        const slotRow = this._createSpinRow('dock-slot', 1, 100, 1,
            _('Custom Position'),
            _('1 is before the first app, 3 is after two apps'));
        dockRow.add_row(slotRow);

        this._watch('dock-position', () => {
            const position = this._settings.get_string('dock-position');
            positionRow.selected = positions.indexOf(position);
            slotRow.sensitive = position === 'custom';
        });

        const hideRow = new Adw.SwitchRow({
            title: _('Hide Show Apps Button'),
            subtitle: _("Hide the dock's own button. Requires Dash to Dock or Ubuntu Dock"),
        });
        this._bind('hide-show-apps-button', hideRow, 'active');
        group.add(hideRow);

        return page;
    }

    _createLayoutPage() {
        const page = new Adw.PreferencesPage({
            title: _('Layout'),
            icon_name: 'view-grid-symbolic',
        });

        page.add(this._createGroup(_('Popup'), _('Changes apply the next time the launcher opens'),
            this._createSpinRow('popup-width', 200, 3840, 10,
                _('Width')),
            this._createSpinRow('popup-height', 200, 2160, 10,
                _('Maximum Height'),
                _('The top and bottom gaps can reduce it')),
            this._createSpinRow('background-opacity', 0, 100, 5,
                _('Background Opacity'),
                _('Below 100, Blur my Shell can blur the area behind the popup')),
            this._createSpinRow('top-fraction', 0, 0.5, 0.01,
                _('Top Gap'),
                _('Smallest gap above the popup, as a fraction of the monitor height')),
            this._createSpinRow('bottom-fraction', 0, 0.5, 0.01,
                _('Bottom Gap'),
                _('Gap below the popup, as a fraction of the monitor height'))));

        page.add(this._createGroup(_('App Tiles'), null,
            this._createSpinRow('icon-size', 16, 128, 8,
                _('Icon Size')),
            this._createSpinRow('cell-width', 48, 256, 8,
                _('Tile Width'),
                _('Sets how many columns fit. Tiles then stretch to fill the popup')),
            this._createSpinRow('cell-height', 48, 256, 8,
                _('Tile Height'))));

        page.add(this._createGroup(_('Grid'), null,
            this._createSpinRow('min-cols', 1, 20, 1,
                _('Minimum Columns')),
            this._createSpinRow('max-cols', 0, 20, 1,
                _('Maximum Columns'),
                _('0 is automatic')),
            this._createSpinRow('col-spacing', 0, 64, 2,
                _('Horizontal Spacing')),
            this._createSpinRow('row-spacing', 0, 64, 2,
                _('Vertical Spacing')),
            this._createSpinRow('grid-margin-px', 0, 120, 2,
                _('Inset'),
                _('Taken off the popup size when fitting the columns'))));

        return page;
    }

    _createOptionsPage() {
        const page = new Adw.PreferencesPage({
            title: _('Options'),
            icon_name: 'preferences-other-symbolic',
        });

        page.add(this._createGroup(_('General'), null,
            this._createShortcutRow(),
            this._createSpinRow('animation-time', 0, 1000, 10,
                _('Animation Duration'),
                _('In milliseconds, 0 turns the animation off'))));

        page.add(this._createHiddenAppsGroup());

        const resetButton = new Gtk.Button({
            label: _('Restore Defaults'),
            halign: Gtk.Align.CENTER,
            css_classes: ['pill', 'destructive-action'],
        });
        resetButton.connect('clicked', () => this._confirmReset());
        const resetGroup = new Adw.PreferencesGroup();
        resetGroup.add(resetButton);
        page.add(resetGroup);

        return page;
    }

    _createHiddenAppsGroup() {
        const group = new Adw.PreferencesGroup({
            title: _('Hidden Apps'),
            description: _('Use the exact name, or * for any characters. "Libre*" hides all of LibreOffice'),
        });

        const entryRow = new Adw.EntryRow({
            title: _('Add App Name or Pattern'),
            show_apply_button: true,
        });
        entryRow.connect('apply', () => {
            const pattern = entryRow.text.trim();
            const patterns = this._settings.get_strv('hidden-apps');
            if (pattern && !patterns.includes(pattern))
                this._settings.set_strv('hidden-apps', [...patterns, pattern]);
            entryRow.text = '';
        });
        group.add(entryRow);

        let rows = [];
        this._watch('hidden-apps', () => {
            rows.forEach(row => group.remove(row));
            rows = this._settings.get_strv('hidden-apps').map(pattern => {
                const row = new Adw.ActionRow({title: pattern, use_markup: false});
                row.add_suffix(this._createIconButton('user-trash-symbolic', _('Remove'), () =>
                    this._settings.set_strv('hidden-apps',
                        this._settings.get_strv('hidden-apps').filter(p => p !== pattern))));
                group.add(row);
                return row;
            });
        });

        return group;
    }

    _confirmReset() {
        const dialog = new Adw.AlertDialog({
            heading: _('Restore Default Settings?'),
            body: _('Every Kiwi Launcher setting will be reset to its default value. This cannot be undone.'),
            default_response: 'cancel',
            close_response: 'cancel',
        });
        dialog.add_response('cancel', _('Cancel'));
        dialog.add_response('reset', _('Restore Defaults'));
        dialog.set_response_appearance('reset', Adw.ResponseAppearance.DESTRUCTIVE);
        dialog.connect('response::reset', () =>
            this._settings.settings_schema.list_keys().forEach(key => this._settings.reset(key)));
        dialog.present(this._window);
    }

    // Rows

    /** Entry for a theme icon name or an image file, with a file chooser. */
    _createIconRow() {
        const row = new Adw.EntryRow({
            title: _('Custom Icon Name or File'),
            show_apply_button: true,
        });
        row.connect('apply', () => this._settings.set_string('dock-icon', row.text.trim()));
        this._watch('dock-icon', () => {
            row.text = this._settings.get_string('dock-icon');
        });

        row.add_suffix(this._createIconButton('document-open-symbolic', _('Choose Image'), () => {
            const filter = new Gtk.FileFilter({name: _('Images')});
            filter.add_mime_type('image/*');
            const dialog = new Gtk.FileDialog({default_filter: filter});
            dialog.open(this._window, null, (_dialog, result) => {
                try {
                    const file = dialog.open_finish(result);
                    this._settings.set_string('dock-icon', file.get_path());
                } catch (e) {
                    if (!e.matches(Gtk.DialogError, Gtk.DialogError.DISMISSED))
                        throw e;
                }
            });
        }));
        return row;
    }

    _createShortcutRow() {
        const row = new Adw.ActionRow({
            title: _('Keyboard Shortcut'),
            subtitle: _('Opens and closes the launcher'),
            activatable: true,
        });
        const label = new Gtk.Label({css_classes: ['dim-label']});
        const clearButton = this._createIconButton('edit-clear-symbolic', _('Clear Shortcut'), () =>
            this._settings.set_strv('toggle-launcher', []));
        row.add_suffix(label);
        row.add_suffix(clearButton);
        row.connect('activated', () => this._captureShortcut());

        this._watch('toggle-launcher', () => {
            const [accelerator] = this._settings.get_strv('toggle-launcher');
            clearButton.visible = !!accelerator;
            label.label = accelerator
                ? Gtk.accelerator_get_label(...Gtk.accelerator_parse(accelerator).slice(1))
                : _('Disabled');
        });
        return row;
    }

    /** Stores the next key combination as the shortcut. */
    _captureShortcut() {
        const toolbarView = new Adw.ToolbarView({
            content: new Adw.StatusPage({
                icon_name: 'preferences-desktop-keyboard-shortcuts-symbolic',
                title: _('Press a Shortcut'),
                description: _('Esc to cancel, Backspace to disable'),
                css_classes: ['compact'],
            }),
        });
        toolbarView.add_top_bar(new Adw.HeaderBar());
        const dialog = new Adw.Dialog({
            title: _('Set Shortcut'),
            content_width: 420,
            content_height: 260,
            child: toolbarView,
        });

        const controller = new Gtk.EventControllerKey({
            propagation_phase: Gtk.PropagationPhase.CAPTURE,
        });
        controller.connect('key-pressed', (_controller, keyval, keycode, state) => {
            const mask = state & Gtk.accelerator_get_default_mod_mask();

            if (mask === 0 && keyval === Gdk.KEY_Escape) {
                dialog.close();
            } else if (mask === 0 && keyval === Gdk.KEY_BackSpace) {
                this._settings.set_strv('toggle-launcher', []);
                dialog.close();
            } else if (Gtk.accelerator_valid(keyval, mask)) {
                // False for modifier keys on their own
                this._settings.set_strv('toggle-launcher',
                    [Gtk.accelerator_name_with_keycode(null, keyval, keycode, mask)]);
                dialog.close();
            }
            return Gdk.EVENT_STOP;
        });
        dialog.add_controller(controller);
        dialog.present(this._window);
    }

    _createSpinRow(key, lower, upper, step, title, subtitle = '') {
        const row = new Adw.SpinRow({
            title,
            subtitle,
            digits: step < 1 ? 2 : 0,
            adjustment: new Gtk.Adjustment({
                lower,
                upper,
                step_increment: step,
                page_increment: step * 5,
            }),
        });
        this._bind(key, row, 'value');
        return row;
    }

    _createLinkRow(title, uri) {
        const row = new Adw.ActionRow({title, activatable: true});
        row.add_suffix(new Gtk.Image({gicon: this._getIcon('external-link-symbolic')}));
        row.connect('activated', () => this._openUri(uri));
        return row;
    }

    _createIconButton(iconName, tooltip, callback) {
        const button = new Gtk.Button({
            icon_name: iconName,
            tooltip_text: tooltip,
            valign: Gtk.Align.CENTER,
            css_classes: ['flat'],
        });
        button.connect('clicked', callback);
        return button;
    }

    _createGroup(title, description, ...rows) {
        const group = new Adw.PreferencesGroup({title, description});
        rows.forEach(row => group.add(row));
        return group;
    }

    _createCard(...rows) {
        return this._createGroup('', null, ...rows);
    }

    // Helpers

    _bind(key, object, property) {
        this._settings.bind(key, object, property, Gio.SettingsBindFlags.DEFAULT);
    }

    /** Runs the callback now and whenever the key changes. */
    _watch(key, callback) {
        this._handlers.push(this._settings.connect(`changed::${key}`, callback));
        callback();
    }

    _getIcon(name) {
        return new Gio.FileIcon({file: this.dir.resolve_relative_path(`icons/${name}.svg`)});
    }

    _openUri(uri) {
        new Gtk.UriLauncher({uri}).launch(this._window, null, null);
    }
}
