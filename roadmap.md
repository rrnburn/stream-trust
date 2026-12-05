# Remaining jobs

- [x] EPG category filters: Provider-group pills with counts, combined search/EPG-only filtering, and URL selection; three focused tests passed and empty-library phone/desktop layout checked.
- [ ] EPG category filter Android verification: Try group selection with the phone's saved channel library; preview has no local channels.

- [x] Job 12: Light, Dark, and System theme controls with saved preference, semantic palettes, and native status-bar synchronization; two theme tests plus phone/desktop browser checks passed.
- [ ] Job 12 Android verification: Confirm theme switching and persistence after rebuilding; requires Robbie's device.

- [x] Job 11: Cinematic startup loading screen with initial-readiness gate, reduced-motion support, and five-second safeguard; four startup tests passed and phone/desktop browser startup verified without runtime errors.
- [ ] Job 11 Android verification: Confirm startup with the saved phone library after rebuilding; requires Robbie's device.

- [x] Replace native Xtream XMLTV transfers with bounded JSON EPG requests; 11 focused tests cover parsing, channel matching, timeouts, and partial failures. Preview compilation passed.
- [ ] Verify JSON guide on a rebuilt Android app; requires Robbie's device and provider connection.

- [x] Implement optional secret-based Android test signing and validated increasing build versions; missing secret preserves existing builds with a warning.
- [ ] Enable stable signing: Robbie must add ANDROID_DEBUG_KEYSTORE_BASE64 in GitHub Actions; private key generation/backup stays on his computer.
- [x] Stop old Live TV audio and delayed playback callbacks when changing channels; retain the existing per-channel player key.
- [x] Detect existing video downloads without regex or scoped-storage existence-check failures; verify history entries through DownloadManager file access.
- [x] Verify configuration repeatability and playback cleanup: 17 focused tests passed; preview compilation reports build OK.
- [ ] Android CI/device verification: Build APK, install successive consistently signed versions, confirm retained downloads and rapid channel switching. Requires GitHub Actions and a physical device.

- [x] Job 4: Full-library native SQLite search, debounced input, category filters, 30-item pages, and detail lookup independent of startup hydration.
- [x] Phone verification: Search responsiveness confirmed by Robbie.
- [x] Download follow-up: Remove redirect pre-probes and external DNS/IP fallbacks; allow generic FileTransfer failures to reach the Filesystem engine.
- [ ] Phone verification: Retry a download on a rebuilt Android app; provider/network access and physical device are required.

Previously discussed optional work, not included in Job 4: manual Sync Guide button and parent-series resolution in Library History.