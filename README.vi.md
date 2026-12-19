<p align="center">
<img src="assets/banner.svg" alt="Kiro Desk banner" width="100%"/>
</p>

<p align="center">
<a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-yellow.svg" alt="License: MIT"/></a>
<a href="https://github.com/luandnh/kiro-desk/actions/workflows/test.yml"><img src="https://github.com/luandnh/kiro-desk/actions/workflows/test.yml/badge.svg" alt="Tests"/></a>
</p>

<p align="center">
<a href="README.md">Read in English</a>
</p>

Giao diện web workspace cho [`kiro-cli`](https://kiro.dev) thông qua Agent Client Protocol (ACP). Tác vụ dài chạy liên tục phía server; khi kết nối lại, client tự động replay chính xác phần bị lỡ.

## Tính năng

- **Chats**: tìm kiếm, đổi tên, ghim, nhóm theo ngày, chỉnh sửa và branch cuộc trò chuyện. Session rảnh tự chuyển dormant và resume khi cần.
- **Projects**: nhóm chat theo thư mục nằm trong `fileRoot`. Tạo chat mới trong project gần đây, thêm thư mục hoặc dùng Scratch workspace trống. Xóa project vẫn giữ nguyên chat (chuyển về Scratch) và không chạm tới file trên đĩa.
- **External sessions**: duyệt và đọc các session tạo từ terminal hoặc Kiro IDE, và tiếp tục ngay trong Kiro Desk khi kiro cho phép. Xóa chat đã adopt không xóa session gốc trong kiro.
- **Thao tác hội thoại & export**: sao chép tin nhắn, branch từ bất kỳ lượt nào và xuất hội thoại sang Markdown.
- **Model, effort và agent**: tùy chỉnh cho từng chat, hiển thị tiêu đề từ kiro, context usage và credits trực tiếp.
- **Hiển thị phong phú**: Markdown, LaTeX, sơ đồ Mermaid, code highlight, tóm tắt tool call, trình duyệt file workspace, transcript của subagent, widget tương tác inline (`show_widget`) và lựa chọn nhanh (`show_choice`).
- **Settings**: quản lý cấu hình mặc định của kiro, MCP servers, skills và các thiết bị đã đăng nhập.
- **Giao diện**: chế độ sáng, tối hoặc theo hệ thống, độ rộng cột chat tiêu chuẩn hoặc rộng, lưu trên trình duyệt.
- **PWA**: có thể cài đặt lên desktop hoặc màn hình chính.

## Cài đặt & Chạy

Yêu cầu Node 24+ và [`kiro-cli`](https://kiro.dev) 3.x đã đăng nhập.

```bash
git clone https://github.com/luandnh/kiro-desk.git
cd kiro-desk
npm install
npm run build
npm start                  # in ra access token và URL truy cập
```

Có thể link CLI dùng global từ repo:

```bash
npm link --workspace @luandnh/kiro-desk
kiro-desk                  # chạy server ở foreground
kiro-desk service install  # tùy chọn: cài thành systemd user service
```

| Lệnh | Mô tả |
|---|---|
| `kiro-desk start` | Chạy server ở foreground (mặc định) |
| `kiro-desk token` | In access token hiện tại |
| `kiro-desk reset-token [value]` | Đặt token mới và đăng xuất tất cả thiết bị |
| `kiro-desk doctor` | Kiểm tra kiro-cli, cấu hình, thư mục dữ liệu, web app và MCP server |
| `kiro-desk mcp` | Chạy widget MCP server qua stdio (kiro tự spawn lệnh này) |
| `kiro-desk service install \| uninstall \| status` | Quản lý systemd user service |

Agent `kiro-desk` được cấp sẵn widget tools. Để gắn cho agent khác:

```bash
kiro-cli mcp add --name kiro-desk --agent <agent> --command kiro-desk --args mcp
```

## Cấu hình

Cấu hình lưu tại `~/.config/kiro-desk/config.json` (quyền `0600`). Một số tùy chọn có thể ghi đè bằng biến môi trường khi khởi chạy.

| Config key | Biến môi trường | Mặc định | Mô tả |
|---|---|---|---|
| `host` | `KIRO_DESK_HOST` | `0.0.0.0` | Địa chỉ bind |
| `port` | `KIRO_DESK_PORT` | `4319` | Cổng server |
| `token` | `KIRO_DESK_TOKEN` | _(tự sinh)_ | Token đổi lấy cookie theo từng thiết bị |
| `kiroBin` | `KIRO_DESK_KIRO_BIN` | `kiro-cli` | Đường dẫn tới `kiro-cli` |
| `defaultCwd` | | cwd | Thư mục làm việc cho chat mới |
| `defaultAgent` | | `kiro-desk` | Agent mặc định khi `chat.defaultAgent` của kiro chưa đặt |
| `fileRoot` | | `/` | Thư mục gốc giới hạn file browser và projects |
| `kiroSessionsDir` | | `~/.kiro/sessions` | Thư mục lưu session của kiro |
| `maxLiveSessions` | | `6` | Số process kiro chạy đồng thời tối đa |
| `maxUploadBytes` | | `104857600` | Dung lượng upload tối đa (byte) |
| _(chỉ env)_ | `KIRO_DESK_DATA_DIR` | `~/.kiro-desk` | Nơi lưu `kiro-desk.db` và uploads |
| _(chỉ env)_ | `KIRO_DESK_WEB_DIST` | cạnh bundle | Thư mục web app đã build |

Nếu dùng ngoài mạng LAN, hãy đặt reverse proxy TLS phía trước hỗ trợ WebSocket upgrade với read timeout dài. PWA bắt buộc chạy qua HTTPS.

## Bảo mật

Kiro Desk tự động cho phép (một lần) mọi tool call mà kiro yêu cầu quyền, vì vậy quyền truy cập Kiro Desk tương đương quyền shell trên máy. Các rule deny của kiro vẫn được áp dụng và không lưu rule "always allow". Access token chỉ lưu dạng hash và `/api/login` có giới hạn số lần thử sai. Xem thêm [SECURITY.md](SECURITY.md).

## Phát triển

```bash
npm install
KIRO_DESK_TOKEN=dev npm run dev   # chạy song song dev server và web
npm run typecheck                 # kiểm tra type tất cả workspace
npm test                          # chạy unit test và DOM test
npm run build                     # build shared, web và bundle server
npm run e2e                       # chạy test end-to-end replay
```

Cấu trúc workspace:
- `shared/` — kiểu dữ liệu giao thức và DTO dùng chung
- `web/` — frontend React 18 + Zustand 5 + Vite 6
- `server/` — backend Fastify 5 + WebSocket và CLI

## Ghi nhận

Kiro Desk được phát triển tiếp từ [casper](https://github.com/joeyshi12/casper) của Joey Shi, bổ sung thêm các tính năng mới và thiết kế lại giao diện.

## Giấy phép

MIT. Xem [LICENSE](LICENSE).
