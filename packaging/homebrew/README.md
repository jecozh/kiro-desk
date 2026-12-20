# Homebrew Tap Templates for Kiro Desk

Copy `Formula/kiro-desk.rb` and `Casks/kiro-desk.rb` into a public GitHub repository named `luandnh/homebrew-tap` and replace each `REPLACE_WITH_*_SHA256` placeholder with the SHA-256 of the corresponding release asset from [GitHub Releases](https://github.com/luandnh/kiro-desk/releases):

```bash
shasum -a 256 kiro-desk-macos-arm64.tar.gz kiro-desk-linux-x64.tar.gz "Kiro Desk_1.2.1_aarch64.dmg"
```

Once published to `luandnh/homebrew-tap`, users can install with:

```bash
brew tap luandnh/tap
brew install kiro-desk          # standalone Rust CLI
brew install --cask kiro-desk   # macOS Desktop App
```
