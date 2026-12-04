# Names and logos

The [MIT License](LICENSE) covers Phevere's code: you may use, change and share it. It does not cover the **Phevere** name and icon, which identify the official builds.

## What you may do

- Say what your work is based on, for example "a fork of Phevere" or "built with Phevere's dictionary core".
- Share unmodified official builds from [GitHub Releases](https://github.com/thd2020/phevere/releases) under their own names.
- Use the name to refer to the official apps, for example in articles, reviews and teaching.

## What a modified version must do

- Use a different name and icon, so people do not take it for the official app.
- Use its own sync server settings, or none. `HOLARKY_ACCOUNT` in `packages/core/src/account.ts` points at the hosted sync service for official builds. Change `apiBase` (or set it to `''`, which turns sign-in off) before publishing a modified build.
- Not suggest that the upstream maintainer made, checked or supports it.

## Asking

For anything else, ask [thd2020](https://github.com/thd2020) first.
