# The database, and packages for macOS on Apple silicon. `make` lists the targets.

# The database to import into and to put into the filled builds: by default, the app's own.
DB ?= $(HOME)/Library/Application Support/rutracker-browser/rutracker.db
# The dump for `import` and `update`. Empty: the newest rutracker-YYYYMMDD.xml.xz in ~/Downloads.
DUMP ?=

NAME := RuTracker Browser
VERSION := $(shell node -p "require('./package.json').version")
EMPTY_APP := release/mac-arm64/$(NAME).app
FULL_APP := release/full/$(NAME).app
FULL_DMG := release/$(NAME)-$(VERSION)-arm64-full.dmg

.PHONY: help import update app dmg app-full dmg-full
# All of them write to out/ and release/.
.NOTPARALLEL:

help:
	@echo "make import    new database from a dump, replaces the current one when it is complete"
	@echo "make update    add a newer dump to the current database, faster"
	@echo "make app       $(EMPTY_APP), empty database"
	@echo "make dmg       the same and a .dmg"
	@echo "make app-full  $(FULL_APP), with the database inside"
	@echo "make dmg-full  the same and a .dmg"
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
