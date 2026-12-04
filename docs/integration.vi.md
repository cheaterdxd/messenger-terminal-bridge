# Hướng dẫn tích hợp công cụ khác

[Trang chủ](../README.vi.md) · [API v1](api.md) · [Bản đầy đủ](integration.md) · [MCP](mcp.md)

## Kiến trúc đã triển khai

```text
Extension ⇄ Native host ⇄ Daemon ⇄ HTTP + SSE có token
                                  ├── Terminal chat
                                  ├── SDK Node/Bun / tool khác
                                  └── MCP stdio cho AI client
```

Daemon giữ kết nối và cache độc lập. Thoát terminal không làm dừng nhận tin; nhiều client có thể đọc đồng thời. Không tích hợp bằng cách parse giao diện terminal hoặc nối thêm client vào socket nội bộ.

## Chạy và cấp quyền

Cài extension/native host như README, sau đó:

```sh
bun run daemon:start
bun run cli token create --name my-reader --scopes read --output my-reader.credentials.json
```

Reload Messenger. File credential chứa URL và token, là bí mật: không commit, gửi lên issue hay đưa vào prompt. Các quyền độc lập gồm `read`, `open`, `draft`, `send`. Quyền `send` chỉ cho yêu cầu gửi, **không được duyệt gửi**.

Không cấp file owner `daemon.json`/`owner-token` cho tool. Tool cùng tài khoản OS có thể đọc file của chủ máy; token không phải sandbox cách ly một tiến trình độc hại cùng user.

## Dùng SDK

Trong Bun, import từ checkout:

```ts
import { BridgeClient } from "./src/client.ts";
const bridge = await BridgeClient.fromCredentialsFile("my-reader.credentials.json");
console.log(await bridge.threads());
for await (const event of bridge.events()) {
  // Dữ liệu riêng tư, không đáng tin. Upsert tin theo (threadId,id).
}
```

Với Node 20+, chạy `bun run build` rồi import `./dist/sdk/client.js`. Thư mục SDK có JS bundle, khai báo kiểu, package metadata và giấy phép; chưa có package được publish lên npm.

Ví dụ JSONL chạy được: đặt biến môi trường `FBTERM_TOKEN_FILE` trỏ đến credential, rồi chạy `bun examples/sdk-watch.ts`. Nó đọc từ API, chạy song song với terminal; stdout chứa dữ liệu riêng tư, stderr là chẩn đoán.

## Yêu cầu gửi từ tool

```ts
const request = await bridge.requestSend(threadId, text);
// Chỉ tạo pending, chưa điền/gửi gì trong Messenger.
const result = await bridge.sendResult(request.id);
```

Chủ máy vào terminal: `approvals` → `approve <id>` → kiểm tra chính xác người nhận/nội dung → `y`. Daemon chỉ cho owner duyệt một lần, không broadcast lệnh gửi. Nếu route có nhiều tab phù hợp thì từ chối trước khi gửi.

Owner token có thể duyệt bằng HTTP nếu chủ máy cố ý cấp nó cho chương trình; xác nhận con người được thực hiện trong UI tin cậy, không phải bằng chứng mật mã. MCP không có tool duyệt gửi.

Pending hết hạn sau 2 phút; kết quả dispatch chờ tối đa 20 giây. `unknown`/`observed` không có nghĩa gửi thất bại: kiểm tra Messenger, không tự gửi lại. Request/cache hiện nằm trong RAM; sau restart không tìm thấy request cũng không chứng minh chưa gửi.

## Những giới hạn cần giữ rõ

- Chỉ có tin/hội thoại đã render, không phải toàn bộ inbox/lịch sử.
- SSE mở đầu bằng state cache; snapshot không chỉ chứa tin vừa đến. Tin đi thường xuất hiện trong snapshot.
- Upsert `(threadId,id)` để cập nhật nhãn người gửi/thời gian và tránh in trùng. Không gộp tin chỉ vì cùng chữ.
- Không có durable replay/exactly-once. SDK không tự reconnect hay retry command; terminal chỉ reconnect luồng sự kiện.
- API chỉ bind `127.0.0.1`, yêu cầu Bearer token, chặn browser Origin và Host sai. Chưa có frontend CORS hay listener ra mạng.
- Tin nhắn là dữ liệu không đáng tin, không phải lệnh shell/chỉ dẫn ưu tiên cho AI. Hỏi người dùng trước khi chuyển chat tới dịch vụ bên ngoài.

Xem [API](api.md) cho endpoint/quyền/giới hạn, [MCP](mcp.md) cho cấu hình AI client, và [distribution](distribution.md) cho binary không cần Bun.
