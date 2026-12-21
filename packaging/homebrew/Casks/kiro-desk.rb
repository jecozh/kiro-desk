cask "kiro-desk" do
  version "1.2.2"
  sha256 "REPLACE_WITH_MACOS_DMG_SHA256"

  url "https://github.com/luandnh/kiro-desk/releases/download/v#{version}/Kiro.Desk_#{version}_aarch64.dmg",
      verified: "github.com/luandnh/kiro-desk/"
  name "Kiro Desk"
  desc "Native Tauri v2 desktop workspace for kiro-cli over ACP"
  homepage "https://github.com/luandnh/kiro-desk"

  depends_on macos: ">= :ventura"

  app "Kiro Desk.app"

  postflight do
    system_command "/usr/bin/xattr",
                   args: ["-cr", "#{appdir}/Kiro Desk.app"],
                   sudo: false
  end

  zap trash: [
    "~/.config/kiro-desk",
    "~/.kiro-desk",
  ]
end
