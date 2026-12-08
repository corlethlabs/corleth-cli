# Corleth CLI

Corleth's AI coding agent for the terminal. A fork of [Kilo CLI](https://github.com/Kilo-Org/kilocode), which is based on [opencode](https://github.com/anomalyco/opencode).

## Install

```sh
curl -fsSL https://corleth.com/install-cli.sh | sh
```

On Windows: `irm https://corleth.com/install-cli.ps1 | iex`

Then run `corleth login` and `corleth`.

## Build

Requires [Bun](https://bun.sh) 1.3.14 and [Zig](https://ziglang.org) 0.15.2 (set `ZIG` if it isn't on your `PATH`). Build from a directory outside your home folder.

```sh
bun install
cd packages/opencode
bun run script/kilocode/build-corleth.ts --target=linux-x64-baseline --version=0.0.0-dev \
  --service-url=https://corleth.com --dist=dist/production/0.0.0-dev
```

## License

MIT. See [LICENSE](LICENSE).
