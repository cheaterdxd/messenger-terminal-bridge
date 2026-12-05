# Messenger Terminal Bridge

[English](README.md) · [Tích hợp](docs/integration.vi.md) · [API](docs/api.md) · [MCP](docs/mcp.md) · [Binary](docs/distribution.md)

Đọc/trả lời Messenger qua Chrome extension, Native Messaging và daemon cục bộ. Không lấy cookie, không gọi API nội bộ Facebook. Dự án thử nghiệm, không thuộc Meta; chỉ đọc được tin/hội thoại Messenger đã render.

```text
Messenger DOM ⇄ Extension ⇄ Native host ⇄ Daemon độc lập
                                         ├── Terminal chat
                                         ├── HTTP API + SSE có token
                                         ├── SDK Node/Bun
                                         └── MCP stdio cho AI client
```

Daemon giữ kết nối/cache. Thoát terminal không dừng quan sát; nhiều tool có thể đọc đồng thời. Giấy phép [MIT](LICENSE), bản quyền © 2026 cheaterdxd; dependency giữ giấy phép riêng.

## Cài nhanh trên Linux

Sau khi clone hoặc giải nén repo, chạy **một lệnh trong thư mục repo**:

```sh
bash scripts/install-linux.sh
```

Hỗ trợ Linux **x86_64 dùng glibc** và Google Chrome bản native (không phải Flatpak/Snap). Chrome cần có sẵn. Script tự lấy Bun đúng phiên bản nếu thiếu, kiểm SHA-256 đã pin trong repo, cài dependency của dự án, build binary, cài theo user và khởi động daemon. Trên Debian/Ubuntu, nếu thiếu công cụ tải/giải nén, script có thể hỏi mật khẩu `sudo` để cài bằng `apt-get`; **không chạy cả script bằng sudo**.

Sau khi xong:

1. Vào `chrome://extensions` → bật Developer mode → Load unpacked → chọn **đường dẫn extension mà script in ra**, mặc định `~/.local/share/fbterm/extension`. Đây là thư mục ẩn; có thể dán đường dẫn tuyệt đối vào hộp chọn thư mục. Không load `extension/` trong repo cho cách cài này.
2. Mở/reload Messenger.
3. Mở chat bằng `~/.local/share/fbterm/bin/fbterm chat`.

**Không cần copy/nhập Extension ID.** Script gắn public key vào bản extension đã cài và đăng ký đúng ID trước khi bạn load; key được giữ khi cài lại, còn extension trong repo không đổi. Sau khi cài thành công, runtime không phụ thuộc checkout hay Bun.

**Mỗi lần chạy đều kiểm tra bản cũ.** Sau khi build mới thành công, script xác thực daemon cũ bằng quyền owner, dừng daemon đã xác minh, sao lưu và gỡ đăng ký native host cũ rồi cài mới, kể cả khi bản cài thủ công dùng Extension ID khác. Token và key/ID của bản quick install được giữ lại. Socket Unix chết được kiểm tra và dọn tự động. Nếu còn listener cũ/bị treo, script xác minh đúng tiến trình fbterm cùng user qua Linux `/proc`, gửi TERM rồi mới KILL nếu nó vẫn không thoát. Khi chuyển từ bản cũ, bạn vẫn cần tắt/gỡ extension cũ trong Chrome và load đường dẫn mới; script không sửa danh sách extension của trình duyệt. Cấu hình hỏng, không nhận diện được hoặc daemon không xác minh được sẽ được giữ nguyên để kiểm tra.

Script không sửa PATH/profile, không cài Chrome, không tạo service tự chạy khi boot và không gửi tin nhắn. Xem [cài nhanh, nâng cấp và giới hạn](docs/distribution.md#linux-one-command-setup).

## Cài từ source

Yêu cầu Windows/Linux, Google Chrome và Bun (phiên bản phát triển trong `.bun-version`).

```sh
git clone https://github.com/cheaterdxd/messenger-terminal-bridge.git
cd messenger-terminal-bridge
bun install --frozen-lockfile
```

1. Vào `chrome://extensions`, bật Developer mode, Load unpacked → `extension/`, copy ID.
2. Đăng ký: `bun run install-host -- <chrome-extension-id>`.
3. **Chuyển từ bản cũ:** thoát terminal/reader đang giữ socket trước khi chạy daemon.
4. Chạy:
   ```sh
   bun run daemon:start
   bun run start
   ```
5. Mở/reload `https://www.facebook.com/messages/` hoặc `https://www.messenger.com/`.

`bun run daemon` chạy foreground để chẩn đoán. `bun run daemon:stop` dừng nền. Daemon dạng detached chưa phải Windows Service/systemd, không tự khởi động sau boot/crash.

## Dùng binary không cần Bun

Build: `bun run build` cho máy hiện tại, `bun run build:all` cho Windows/Linux x64. Xem output `dist/`, load thư mục extension kèm theo, rồi:

```text
fbterm install <extension-id>
fbterm daemon start
fbterm chat
```

PowerShell dùng `.\fbterm.exe`, Linux dùng `./fbterm` và `chmod +x` nếu cần. Installer chép binary vào thư mục state/bin của user và đăng ký host; không cần admin, không tự thay PATH. [Hướng dẫn đầy đủ](docs/distribution.md). Build local/CI không có nghĩa đã publish release hay ký mã.

## Lệnh chat

| Lệnh | Chức năng |
| --- | --- |
| `list` / `open <id>` | Danh sách cache / mở hội thoại đã tải. |
| `send <text>` | Hỏi `y`, tạo và duyệt một yêu cầu của chủ máy. |
| `draft <text>` | Chỉ điền nháp, bạn bấm gửi thật. |
| `notifications` / `notifications clear` | Xem / xóa nhắc nhở cục bộ; không đánh dấu đã đọc trên Messenger. |
| `bell on` / `bell off` | Bật / tắt chuông terminal cho phiên chat hiện tại. |
| `approvals` | Xem yêu cầu gửi từ tool ngoài. |
| `approve <id>` | Hiện người nhận + nội dung chính xác, hỏi `y` trước khi duyệt. |
| `pick-send` | Chọn nút gửi; cú click chọn không gửi tin. |
| `trace on` / `trace off` | Chẩn đoán editor/ID băm, không ghi nội dung trong dòng trace. |
| `health` | Xem build từng lớp, độ mới quan sát trang/editor và gợi ý khôi phục thủ công. |
| `refresh` / `help` / `quit` | Quét lại / trợ giúp / thoát chat, không dừng daemon. |

Dải trạng thái cho biết kết nối/build và lần quan sát trang gần nhất, không khẳng định chắc chắn gửi được. `health` hoặc `bun run cli doctor` (`fbterm doctor`) chỉ chẩn đoán; không tự reload, restart hay gửi lại. Nếu worker cũ: reload extension rồi reload Messenger; nếu chỉ content script cũ: reload tab Messenger. Xem [hướng dẫn health và lifecycle](docs/runtime-health.md).

Ô nhập ghim đáy, PgUp/PgDn cuộn chat, ↑/↓ lịch sử lệnh. `bun run start -- --plain` dùng text cũ.

Dòng cuối luôn hiện `Alerts` và trạng thái chuông. Bộ đếm gom hội thoại có dấu chưa đọc đã tải cùng tin đến/chuyển sang chưa đọc mới quan sát, giữ đến khi chạy `notifications clear`; không phải số tin chính xác hay xác nhận đã đọc. Lịch sử ban đầu, dòng sidebar chưa đọc mới tải và cache khi reconnect không phát chuông; tin nhận diện là của bạn không tạo nhắc nhở.

Chuông mặc định tắt: dùng `bell on` hoặc mở bằng `fbterm chat --bell` (source: `bun run start -- --bell`). Tối đa một tiếng mỗi ba giây, không xếp hàng phát lại; `--plain`/output không phải TTY không phát chuông. Âm thanh/hiệu ứng thực tế phụ thuộc cấu hình terminal. Cài đặt và việc xóa nhắc chỉ áp dụng cho phiên chat, không ghi nội dung tin hay cấu hình thông báo xuống đĩa. Chỉ báo những gì DOM đã tải quan sát được, và cần giữ chat client đang chạy.

`confirmed` chỉ là bằng chứng DOM của tin đi, không phải xác nhận server giao/đọc. `observed`/`unknown` cần kiểm tra Messenger trước khi thử lại. Không tự retry lệnh gửi. Request/cache ở RAM; sau restart không thấy request cũng không chứng minh chưa gửi.

## Cấp quyền cho tool / MCP

```sh
bun run cli token create --name my-tool --scopes read --output my-tool.credentials.json
```

Tool dùng file đó qua SDK hoặc Bearer HTTP; MCP nhận `FBTERM_TOKEN_FILE`, mặc định chỉ đọc. Không cấp file owner `daemon.json`/`owner-token` cho agent. Quyền `send` chỉ tạo pending; chủ máy phải duyệt trong terminal. MCP không có tool duyệt.

API chỉ bind `127.0.0.1`, chặn Origin/Host sai, có scope `read/open/draft/send`. Token không phải sandbox chống tiến trình độc hại cùng user OS. Chat là dữ liệu không đáng tin; không coi nó là lệnh/chỉ dẫn ưu tiên, hỏi người dùng trước khi chuyển tới AI provider.

Xem [tích hợp](docs/integration.vi.md), [API v1](docs/api.md), [MCP](docs/mcp.md). Ví dụ `examples/sdk-watch.ts` chạy song song với chat; `examples/read-events.ts` là receiver nội bộ cũ, chỉ dùng khi đã dừng daemon.

## Repo và kiểm tra

Private vulnerability reporting và bảo vệ main đã bật/xác minh qua GitHub API. Main yêu cầu PR + hai CI check Windows/Linux, cấm force-push/xóa và áp dụng cả admin. Peer approval bằng 0 để phù hợp repo một maintainer. Workflow/code mới vẫn cần đưa lên nhánh/PR để hosted CI chạy.

```sh
bun run check  # strict typecheck + unit/integration/docs tests
bun x playwright install --with-deps chromium
bun run test:browser
bun run build
bun scripts/smoke-build.ts
```

Browser gate chạy Chromium thật trên trang giả lập cục bộ, daemon/API/SSE thật, nhưng worker/native transport là giả lập; không đăng nhập hay gửi tới người thật. Có thể chạy `bun run test:soak -- --seconds 1800` để yêu cầu soak fixture 30 phút. Kết quả fixture không thay thế kiểm chứng Messenger thật hoặc Linux thật khi đang ở Windows.

Không đưa tin nhắn thật, tên/ID người tham gia, cookie, token, HAR hay ảnh chat riêng lên issue/test. Đọc [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md) và [roadmap](docs/roadmap.md). Chưa có npm/browser-store/GitHub release tự động.

Tiêu chuẩn kỹ thuật và phần còn thiếu trước release: [review / quality gates](docs/reviews/engineering-review.md).

## Gỡ

Dừng daemon, đóng MCP/chat, gỡ extension rồi chạy `fbterm uninstall-host --yes` (source: `bun run cli uninstall-host --yes`). Sau khi mọi process thoát, có thể xóa `%LOCALAPPDATA%\fbterm` trên Windows hoặc `~/.local/share/fbterm` trên Linux để xóa token/binary. Chi tiết trong [distribution](docs/distribution.md).
