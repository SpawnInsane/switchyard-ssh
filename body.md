# Release notes

- Report a bug or request a feature straight from the status bar: **Report a bug** and **Request a feature** open the repository's GitHub issue form with the matching template already selected, a title prefix, and — for bug reports — the installed version and your operating system filled in where they can be detected.
- Import keyword lists from `.ini` files into **Keyword highlighting**, with their colours, bold, reverse video, underline, blink, match-case, and regular-expression patterns preserved. Re-importing the same list updates it in place.
- Keep the Device Manager in the order you set: the sort selector is gone, and sessions and folders stay where you drop them. Use drag and drop, or **Move up** and **Move down** in the right-click menu, to arrange them.
- Resize the Device Manager by dragging its right edge, double-click the edge or press **Enter** on it to restore the default width, and minimize the whole panel to a narrow rail from the toolbar.
- Switch the Device Manager to a compact list that shows only session names, so more sessions fit on screen at once. The width, compact list, and minimized panel are remembered between launches.
- Expand or collapse every folder and subfolder from the Device Manager toolbar, or toggle one folder at a time from its right-click menu.
- Dependency updates now go through the develop, preview, and stable release flow, so security patches are tested in a release candidate before they reach a stable release.
- A release candidate is no longer generated when a `pre-release` build lands while a `pre-release` → `main` pull request is open, so the pending release keeps the version it is being promoted with.
- The automated version and release-note commits are now signed with a dedicated release key, so promotions no longer need a signature bypass.
- Importing a settings export now brings your saved logins with it: each saved credential becomes a vault login, and every session is tied to the login it used.
- If the export is protected by a configuration passphrase, the import asks for it once and shows which logins it unlocks; skip it to import the sessions without those passwords.
- Re-importing the same export updates the logins in place instead of duplicating them.
- Delete several folders at once: select them in the Session Manager with Ctrl- or Shift-click, then choose **Delete folders…** from the right-click menu. The confirmation lists how many folders and saved sessions will go.
- The repository now publishes a code of conduct, contribution guidelines, and a pull request template, so every contribution follows the same review, branch, and release-note requirements.
- Fix a build break the dependency update introduced: the saved login import now uses the updated AES (CBC) library, so the app compiles and imports settings exports as before.
- Saved logins imported from a settings export are filed by where the export kept them: entries from the export's own credentials list (the named logins your sessions share) become vault logins every device can pick, while a password only one session saved stays with that session and never appears in the vault. A session-bound login is removed once no saved device uses it, and re-importing the same export moves entries to the right place.
- Drag the Device Manager to its narrowest width without it spilling over the workspace: the list, folder, and add buttons now wrap under the title instead of crossing the divider.
- The AI review now covers the `develop` → `pre-release` promotion instead of the `pre-release` → `main` release pull request, so findings arrive before a release candidate is published instead of while the stable release is already waiting to merge.
