# The database, packages for macOS on Apple silicon, and the Linux build with its launcher. `make`
# lists the targets.

# The database to import into and to put into the filled builds: by default, the app's own, in
# Electron's userData folder for this system.
ifeq ($(shell uname -s),Darwin)
DB ?= $(HOME)/Library/Application Support/rutracker-browser/rutracker.db
else
DB ?= $(or $(XDG_CONFIG_HOME),$(HOME)/.config)/rutracker-browser/rutracker.db
endif
# The dump for `import` and `update`. Empty: the newest rutracker-YYYYMMDD.xml.xz in ~/Downloads.
DUMP ?=

NAME := RuTracker Browser
VERSION := $(shell node -p "require('./package.json').version")
EMPTY_APP := release/mac-arm64/$(NAME).app
FULL_APP := release/full/$(NAME).app
FULL_DMG := release/$(NAME)-$(VERSION)-arm64-full.dmg
LINUX_BIN := $(CURDIR)/release/linux-unpacked/rutracker-browser
# The file name matches the window class, so the dock groups the window with its launcher.
LAUNCHER := rutracker-browser.desktop
APPLICATIONS := $(HOME)/.local/share/applications

.PHONY: help import update app dmg app-full dmg-full linux linux-install linux-uninstall
# All of them write to out/ and release/.
.NOTPARALLEL:

help:
	@echo "make import    new database from a dump, replaces the current one when it is complete"
	@echo "make update    add a newer dump to the current database, faster"
	@echo "make app       $(EMPTY_APP), empty database"
	@echo "make dmg       the same and a .dmg"
	@echo "make app-full  $(FULL_APP), with the database inside"
	@echo "make dmg-full  the same and a .dmg"
	@echo "make linux     release/linux-unpacked/, empty database"
	@echo "make linux-install    launcher in the app menu, on the desktop and in the dock"
	@echo "make linux-uninstall  remove the launcher"
	@echo "Dump: DUMP=<path>, or else the newest rutracker-YYYYMMDD.xml.xz in ~/Downloads"
	@echo "Database: DB=<path>, or else the app's own"

node_modules: package.json package-lock.json
	npm install
	test -d node_modules/electron/dist || node node_modules/electron/install.js
	touch node_modules

MAKE_DB = node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/make-db.ts "$(DB)" $(if $(DUMP),"$(DUMP)")

import: node_modules
	@$(MAKE_DB) --fresh

update: node_modules
	@$(MAKE_DB)

app: node_modules
	npm run fetch-llama
	npm run build
	npx electron-builder --dir

dmg: node_modules
	npm run dist

app-full: app
	rm -rf release/full
	mkdir -p release/full
	cp -cR "$(EMPTY_APP)" "$(FULL_APP)"
	node scripts/bundle-db.mjs "$(DB)" "$(FULL_APP)"
	codesign --force --deep --sign - "$(FULL_APP)"

dmg-full: app-full
	ln -s /Applications release/full/Applications
	hdiutil create -ov -fs APFS -format ULFO -volname "$(NAME)" -srcfolder release/full "$(FULL_DMG)"

linux: node_modules
	npm run fetch-llama linux-x64
	npm run build
	npx electron-builder --linux dir --x64

# The launcher runs the build in place: rebuild with `make linux` and it keeps working. On Ubuntu 24.04+
# an AppArmor profile with `userns` must cover $(LINUX_BIN) (see AGENTS.md).
linux-install:
	@test -x "$(LINUX_BIN)" || { echo "No $(LINUX_BIN): run make linux first"; exit 1; }
	mkdir -p "$(APPLICATIONS)"
	printf '%s\n' \
		'[Desktop Entry]' \
		'Type=Application' \
		'Name=$(NAME)' \
		'Comment=Browse and search a local RuTracker dump' \
		'Comment[ru]=Просмотр и поиск по локальному дампу RuTracker' \
		'Exec="$(LINUX_BIN)" %U' \
		'Icon=$(CURDIR)/build/icon.png' \
		'Terminal=false' \
		'Categories=Utility;' \
		'StartupWMClass=rutracker-browser' \
		> "$(APPLICATIONS)/$(LAUNCHER)"
	-update-desktop-database "$(APPLICATIONS)"
	desk="$$(xdg-user-dir DESKTOP 2>/dev/null || echo "$$HOME/Desktop")"; \
	if [ -d "$$desk" ]; then \
		install -m 755 "$(APPLICATIONS)/$(LAUNCHER)" "$$desk/$(LAUNCHER)"; \
		gio set "$$desk/$(LAUNCHER)" metadata::trusted true 2>/dev/null || true; \
	fi
	if command -v gsettings >/dev/null; then \
		favs="$$(gsettings get org.gnome.shell favorite-apps)"; \
		case "$$favs" in \
			*"'$(LAUNCHER)'"*) ;; \
			"@as []") gsettings set org.gnome.shell favorite-apps "['$(LAUNCHER)']" ;; \
			*) gsettings set org.gnome.shell favorite-apps "$${favs%]}, '$(LAUNCHER)']" ;; \
		esac; \
	fi

linux-uninstall:
	rm -f "$(APPLICATIONS)/$(LAUNCHER)"
	rm -f "$$(xdg-user-dir DESKTOP 2>/dev/null || echo "$$HOME/Desktop")/$(LAUNCHER)"
	-update-desktop-database "$(APPLICATIONS)"
	if command -v gsettings >/dev/null; then \
		favs="$$(gsettings get org.gnome.shell favorite-apps | sed "s/, '$(LAUNCHER)'//; s/'$(LAUNCHER)', //; s/'$(LAUNCHER)'//")"; \
		gsettings set org.gnome.shell favorite-apps "$$favs"; \
	fi
