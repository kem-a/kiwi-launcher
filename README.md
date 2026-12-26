# <img width="48" height="48" alt="Kiwi Launcher logo" src="icons/kiwi-launcher.svg" /> Kiwi Launcher

[![Install on GNOME Extensions](https://img.shields.io/badge/Install_on-GNOME_Extensions-blue?logo=gnome)](https://extensions.gnome.org/extension/12475/kiwi-launcher/)
[![EGO downloads](https://img.shields.io/gnome-extensions/dt/kiwilauncher@kemma?label=EGO%20downloads)](https://extensions.gnome.org/extension/12475/kiwi-launcher/)
![Shell 48-51](https://img.shields.io/badge/GNOME_Shell-48%E2%80%9351-informational?logo=gnome)
[![License](https://img.shields.io/github/license/kem-a/kiwi-launcher)](LICENSE)
[![Latest release](https://img.shields.io/github/v/release/kem-a/kiwi-launcher?semver)](https://github.com/kem-a/kiwi-launcher/releases/latest)
[![Stars](https://img.shields.io/github/stars/kem-a/kiwi-launcher?style=social)](https://github.com/kem-a/kiwi-launcher/stargazers)

A small app launcher that pops up above the dock. Search, categories and your recent apps in one place.

<img src="screenshots/1_light.png" alt="Kiwi Launcher in light style" />

## Features

- Launcher button in Dash to Dock or Ubuntu Dock on every monitor, or in the stock GNOME dash
- Search by app name, `Enter` starts the first match
- Category filters
- Recently used apps in the top row, if app usage history is enabled in GNOME privacy settings
- Global keyboard shortcut, off by default
- Hide apps by name or pattern, for example `Libre*`
- Light, dark and high contrast styles, same as GNOME Shell
- Transparent background with blur, needs Blur my Shell
- Popup size, position, columns, spacing, icon size and animation speed can be changed in settings

Arrow keys move through the apps, `Tab` goes through the other controls and `Esc` closes the launcher.

## Installation

```sh
git clone https://github.com/kem-a/kiwi-launcher.git
cd kiwi-launcher
gnome-extensions pack --extra-source=src --extra-source=icons --extra-source=prefs.css --extra-source=LICENSE .
gnome-extensions install --force kiwilauncher@kemma.shell-extension.zip
```

Log out, log in and enable it:

```sh
gnome-extensions enable kiwilauncher@kemma
```

If you used Compact Launcher before, its settings have to be set again.

## Other extensions

Works well with [Kiwi (is not Apple)](https://extensions.gnome.org/extension/8276/kiwi-is-not-apple/), [Kiwi Menu](https://extensions.gnome.org/extension/8697/kiwi-menu/), [Dash to Dock](https://extensions.gnome.org/extension/307/dash-to-dock/) and [Blur my Shell](https://github.com/aunetx/blur-my-shell).

## Development

Test changes in a nested session:

```sh
dbus-run-session gnome-shell --devkit --wayland
```

On GNOME 48 use `--nested` instead of `--devkit`. The devkit is in `mutter-dev-bin` on Ubuntu and Debian, `mutter-devkit` on Fedora and Arch.

## Credits

Kiwi Launcher started as a fork of [Compact Launcher](https://github.com/gilson-fonsaca/compact-launcher) by Gilson Fonsaca. Thanks for the original extension! Its commits are kept in the history here.

- [Gilson Fonsaca](https://github.com/gilson-fonsaca), original author
- [Arnis Kemlers](https://github.com/kem-a), maintainer

## License

[GNU General Public License v3.0](LICENSE)

Copyright © 2026 Gilson Fonsaca (Compact Launcher)  
Copyright © 2026 Arnis Kemlers
