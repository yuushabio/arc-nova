UUID = arc-nova@yuushabio
XDG_DATA_HOME ?= $(HOME)/.local/share
INSTALLBASE = $(XDG_DATA_HOME)/gnome-shell/extensions
INSTALLDIR = $(INSTALLBASE)/$(UUID)
EXTRA_SOURCES = media themes.js menu.js taskbar.js desktopLook.js endSession.js desktopClock.js
ZIP = $(UUID).shell-extension.zip

.PHONY: all schemas zip install enable disable uninstall stylesheet wallpapers clean

all: schemas

schemas: schemas/gschemas.compiled

schemas/gschemas.compiled: schemas/org.gnome.shell.extensions.arc-nova.gschema.xml
	glib-compile-schemas ./schemas

# A zip that `gnome-extensions install` (or the Extension Manager app) accepts
zip: all
	gnome-extensions pack --force $(addprefix --extra-source=,$(EXTRA_SOURCES)) --out-dir=. .
	@echo "Built $(ZIP)"

install: all
	@bundle_dir=$$(mktemp -d); \
	gnome-extensions pack --force $(addprefix --extra-source=,$(EXTRA_SOURCES)) --out-dir="$$bundle_dir" . && \
	gnome-extensions install --force "$$bundle_dir/$(ZIP)"; \
	status=$$?; rm -rf "$$bundle_dir"; exit $$status
	@echo "Installed $(UUID) to $(INSTALLDIR)"
	@echo "Log out and back in, then run: make enable"

enable:
	gnome-extensions enable $(UUID)

disable:
	gnome-extensions disable $(UUID)

uninstall:
	-gnome-extensions disable $(UUID)
	gnome-extensions uninstall $(UUID)

# Regenerate the theme CSS and wallpapers after editing tools/*.py
stylesheet:
	python3 -I tools/gen-stylesheet.py > stylesheet.css

wallpapers:
	python3 -I tools/gen-wallpapers.py

clean:
	rm -f ./schemas/gschemas.compiled $(ZIP)
