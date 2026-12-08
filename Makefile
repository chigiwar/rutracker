# Packages for macOS on Apple silicon. `make` lists the targets.

# The database for the filled builds. Another one: make app-full DB=/path/to/rutracker.db
DB ?= $(HOME)/Library/Application Support/rutracker-browser/rutracker.db

NAME := RuTracker Browser
VERSION := $(shell node -p "require('./package.json').version")
EMPTY_APP := release/mac-arm64/$(NAME).app
FULL_APP := release/full/$(NAME).app
FULL_DMG := release/$(NAME)-$(VERSION)-arm64-full.dmg

.PHONY: help app dmg app-full dmg-full
# All of them write to out/ and release/.
.NOTPARALLEL:

help:
	@echo "make app       $(EMPTY_APP), empty database"
	@echo "make dmg       the same and a .dmg"
	@echo "make app-full  $(FULL_APP), with the database inside"
	@echo "make dmg-full  the same and a .dmg"
	@echo "Database for the full builds: $(DB)"

node_modules: package.json package-lock.json
	npm install
	test -d node_modules/electron/dist || node node_modules/electron/install.js
	touch node_modules

app: node_modules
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
