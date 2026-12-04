# Arc Nova

A Windows-style start menu and taskbar for GNOME Shell 50 and 51 (Ubuntu 26.04), with matching desktop themes.

Arc Nova is a separate extension based on [Arc Menu](https://gitlab.com/LinxGem33/Arc-Menu) by LinxGem33. It uses the classic two-column layout and the original Arc icons, but the code is new and it has its own name, ID (`arc-nova@yuushabio`) and settings, so it can't clash with Arc Menu or ArcMenu.

![The Arc Nova start menu open on the Arc Dark theme, with the bottom taskbar and the desktop clock](docs/screenshots/desktop.jpg)

## Screenshots

| Search as you type | Window previews |
|---|---|
| ![Start menu search for "text", with Text Editor selected](docs/screenshots/search.png) | ![Two Text Editor windows shown as live previews above the taskbar](docs/screenshots/window-picker.jpg) |

**Themes:** Arc Light, Midnight, Ocean, Forest, Rose and High Contrast (Arc Dark is at the top).

![Six desktops, one per theme, each with its own wallpaper, taskbar colour and desktop clock](docs/screenshots/themes.jpg)

**Settings:** the theme gallery.

<img src="docs/screenshots/settings.jpg" alt="The Arc Nova settings window showing the theme gallery" width="560">

## Features

- **Start menu.** Pinned apps, All Programs by category, and search. Search covers app names and keywords, plus built-in actions like *Take a Screenshot* or *Lock Screen*. The right column has your folders, system shortcuts, and Log Out / Lock / Power Off.
  - The search box has focus as soon as the menu opens, so just start typing.
  - Right-click an app, or press the Menu key, for *Pin to Start*, *Pin to Taskbar*, *New Window*, the app's own actions, and *Quit*.
- **Taskbar.** The top bar moves to the bottom.
  - Pinned and running apps sit together, and apps with several windows show a wider indicator dot.
  - Click an app with one window to focus or minimize it. Click an app with several to pick one from live previews: arrow keys or the scroll wheel to move, Enter to switch, × to close a window.
  - Drag icons to reorder pins, or drag a running app into the pins to pin it.
  - A thin *Show desktop* strip sits at the right end.
- **Multiple monitors.** Each monitor gets its own start button, taskbar and clock, and the menu or calendar opens on the monitor you clicked.
- **Log out / power off.** These ask first, with a countdown that ticks every second. Power Off also offers Restart.
- **Themes.** Seven themes, each with an original wallpaper and a matching icon theme, accent colour and light or dark style. *Restore Original Desktop* puts your previous look back.
- **Custom taskbar colour,** with icons and text that switch between light and dark to stay readable.
- **Desktop clock.** The time and date on the desktop, top-right on every monitor by default. Text is light or dark to suit the theme's wallpaper, and it follows your 12/24-hour setting.

## Requirements

- GNOME Shell 50 or 51 (Ubuntu 26.04 ships 50).
- `make`, `glib-compile-schemas` (package `libglib2.0-bin`) and `gnome-extensions` (part of GNOME Shell).
- Optional, recommended: the Papirus and Numix Circle icon packs, which the themes are designed for. Until they're installed, each theme uses a matching Yaru variant.

  ```bash
  sudo apt install papirus-icon-theme numix-icon-theme-circle
  ```

## Install

1. Install it from this folder:

   ```bash
   make install
   ```

2. Log out and back in. On Wayland, GNOME only loads new extensions at login.

3. Enable it:

   ```bash
   make enable
   ```

4. Turn off Ubuntu's own dock, so it doesn't show next to the taskbar:

   ```bash
   gnome-extensions disable ubuntu-dock@ubuntu.com
   ```

To update after changing the code, run `make install` again and log out and back in.

### Install from a zip

`make zip` builds `arc-nova@yuushabio.shell-extension.zip`. Copy that zip to another computer and install it there:

```bash
gnome-extensions install --force arc-nova@yuushabio.shell-extension.zip
```

Then follow steps 2–4 above.

## Set up

Open the settings from the start menu (*Arc Nova Settings*), or with:

```bash
gnome-extensions prefs arc-nova@yuushabio
```

### Themes tab

Click a theme card. With *Change Desktop Too* on, the theme also sets its wallpaper, icon theme, accent colour and light/dark style. The wallpapers are copied to `~/.local/share/backgrounds/arc-nova/`, so they stay even if you remove Arc Nova. *System (Shell Theme)* or *Restore Original Desktop* puts back what you had before the first theme.

### Arc Nova tab

| Section | Settings |
|---|---|
| Layout | Bottom taskbar, a taskbar on every monitor, pinned apps and the date/time on all monitors, Show Desktop strip |
| Taskbar Colour | Pick any colour (transparency included); *Use Theme Colour* goes back to the theme's |
| Desktop Clock | On/off, position (a corner or the centre), light/dark text or *Match Theme*, all monitors or only the main one, size |
| Keyboard | What the Super key opens, and the shortcuts below. Click a shortcut, then press the new keys; Esc cancels, Backspace disables it |
| Panel Button | Start button icon and label, number of search results |
| Menu Content | Whether taskbar pins also show in Start, and whether to show the system shortcuts column |

### Keyboard shortcuts

| Action | Default | Notes |
|---|---|---|
| Open the start menu | `Super`, or `Super+Z` | With *Super Key Opens* set to Activities Overview, only `Super+Z` opens the menu |
| Show all windows (Activities overview) | none on Ubuntu | GNOME's own *Show the overview* shortcut, so it also appears in Settings → Keyboard |
| Show desktop | `Super+D` | GNOME's own *Hide all normal windows* shortcut. Arc Nova makes it a toggle: press again to bring the windows back |

## Uninstall

```bash
make uninstall
```

Log out and back in to finish. Your settings stay in dconf under `/org/gnome/shell/extensions/arc-nova/`; remove them with:

```bash
dconf reset -f /org/gnome/shell/extensions/arc-nova/
```

## Troubleshooting

- **Nothing changed after installing:** log out and back in, then check the extension is enabled:

  ```bash
  gnome-extensions info arc-nova@yuushabio
  ```

- **Errors:** GNOME Shell logs them to the journal:

  ```bash
  journalctl --user -b -o cat | grep -iE "arc-nova|JS ERROR"
  ```

- **Two docks:** the Ubuntu Dock is still on; see step 4 of *Install*.

## Development

| File | What it holds |
|---|---|
| `extension.js` | Enables everything: layout, Super key, shortcuts, Show Desktop, taskbar colour |
| `menu.js` | The start menu and its right-click menu |
| `taskbar.js` | Taskbar, window previews, drag and drop, bottom panel, bars for other monitors |
| `endSession.js` | Log Out / Power Off confirmation with countdown |
| `desktopClock.js` | The desktop clock |
| `desktopLook.js`, `themes.js` | Theme definitions and applying a theme's wallpaper and icons |
| `prefs.js` | The settings window |
| `tools/gen-stylesheet.py` | Generates `stylesheet.css` (run `make stylesheet`) |
| `tools/gen-wallpapers.py` | Renders the theme wallpapers into `media/wallpapers/` (run `make wallpapers`) |

## Credits and licence

Based on Arc Menu by LinxGem33 (GPL-2.0-or-later); the icons in `media/icons/` come from Arc Menu. Arc Nova is distributed under the same licence, GPL-2.0-or-later.
