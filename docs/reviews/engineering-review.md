# Engineering Review & Quality Gates

[Home](../../README.md) · [Contributing](../../CONTRIBUTING.md) · [Security](../../SECURITY.md)

## Kết luận

Đánh giá source ở nhánh đang phát triển, không phải chứng nhận bảo mật, kiểm toán độc lập hoặc cam kết production-ready. Kiến trúc DOM → extension → native host → daemon → clients phù hợp phạm vi trusted-local hiện tại. Chưa có bằng chứng để thay kiến trúc hoặc mở rộng listener ra mạng.

Chuẩn vòng này: kiểm tra TypeScript nghiêm ngặt; thay đổi có test hồi quy; bảo toàn consent/draft; kết quả bất định không được tự gửi lại; build có định danh và kiểm tra artifact; tách bằng chứng fixture, binary và tài khoản thật.

## Findings đã sửa

| Mức | Vị trí | Vấn đề / xử lý | Bằng chứng hồi quy |
| --- | --- | --- | --- |
| P1 | `src/daemon.ts` | Xác thực trước khi đọc body không đủ khi token bị thu hồi giữa lúc upload. Xác thực lại sau async body boundary, trước dispatch. | Partial HTTP upload → revoke → gửi nốt body: 401, không draft. |
| P1 | `src/daemon.ts` | Lỗi lưu revocation từng ngăn đóng SSE đang mở. Đóng reader ngay sau thu hồi trong RAM, trước persistence. | Ép ghi thất bại: 500, reader đóng, request mới 401. Không tuyên bố đã thu hồi bền vững. |
| P1 | `extension/content.js` | Exception trong lời gọi click có thể xảy ra sau side effect, nhưng flag mới được đặt sau await. Đánh dấu bất định ngay trước gọi click. | Click xóa composer rồi throw: `unknown`, đúng một lần gọi. |
| P1 | `src/native-host.ts` | JSON parser error có thể chứa payload; lỗi Chrome frame chỉ destroy stdin nhưng socket có thể còn sống. Bỏ payload khỏi diagnostic, đóng cả socket. | Frame JSON sai có sentinel: host exit 1, disconnect, stderr không chứa sentinel. |
| P1 | `src/daemon-config.ts` | Ghi đè JSON trực tiếp có thể truncate credentials/discovery. Dùng staging file cùng thư mục, exclusive create, private mode và rename. | Replace, failed rename, cleanup; Unix mode assertion chỉ thực thi trên Unix. Không phải fsync durability. |
| P2 | `src/client.ts` | Caller signal từng thay thế timeout mặc định; JSON parse lỗi có thể lộ response qua error. Hợp nhất cancellation/deadline 10s bằng controller và vệ sinh parser errors. | Caller signal + deadline, malformed JSON sentinel. Không phụ thuộc `AbortSignal.any` trên early Node 20. |
| P2 | `src/runtime-health.ts` | Chọn editor hội thoại khác khi không có trang khớp, hoặc không cảnh báo nhiều trang cùng khớp. Không fallback sai hội thoại; báo ambiguity. | Selected thread không khớp / hai trang khớp. |
| P2 | `tsconfig.json`, `scripts/build.ts` | Chưa có whole-project strict gate; SDK declarations dùng `--noCheck`. Thêm strict config cho TS source/tests/scripts/examples/fixtures; sửa lỗi type; build check trước khi xóa dist; declarations strict. | `bun run check`, build, compiled Node smoke. |

Không tăng quyền extension, không truy cập cookie/private Facebook API, không thêm automatic restart/send/retry. Không đăng ký native host vào profile sản xuất để chạy test.

## Phạm vi review

| Khu vực | Đánh giá | Giới hạn |
| --- | --- | --- |
| Kiến trúc/API | Daemon độc lập, scoped clients, pending immutable send, single-use owner approval; giữ mô hình hiện tại. | Không durable idempotency/exactly-once. Không thấy request sau restart không chứng minh chưa gửi. |
| Authentication/storage | Bearer, loopback, Host/Origin checks, bounded requests; đã sửa upload/revocation races. | Raw native bus trusted-local; cùng OS user không phải sandbox. Persistence failure vẫn cần xử lý thủ công. |
| Extension/DOM | Semantic reader, ID reconciliation, draft guards và one-click policy có regression tests. | Plain JS extension chưa thuộc strict TS gate. Fixture không tái tạo React/Lexical/Messenger đầy đủ. |
| SDK/MCP | Read/write scopes, MCP không cung cấp approval, owner credentials không tự load; explicit SSE cancellation. | SDK runtime response validation chưa đầy đủ; transport/frame contract cần tiếp tục củng cố. |
| Terminal UX | Pinned input/cursor/confirmation, wrapping Unicode, escaping control sequences, keyboard history và plain path có test. | Đây là TUI, không áp dụng ARIA/HTML checklist như website. Chưa kiểm chứng screen reader, IME, clipboard paste/multiline và terminal matrix thực tế đầy đủ. |
| Build/supply chain | Bun pin + lockfile, MIT/notices, build identity, Windows/Linux targets, strict gate và compiled smoke. | Hash không phải signature; cross-build không chứng minh chạy Linux. Reproducible metadata không đồng nghĩa binary bit-for-bit reproducibility. |
| CI/governance | Matrix Windows/Linux, pinned actions, read-only workflow permissions, bounded Chromium gate; thêm explicit typecheck step. | Workflow local chưa đồng nghĩa hosted CI đã chạy/passed; không tự push/merge/publish. |
| Dependencies | `bun audit` đã trả không tìm thấy advisory cho 126 packages ở lần chạy local trong vòng review. | Phụ thuộc feed/thời điểm; không phải rà soát supply-chain hay loại trừ mọi vulnerability. |

## Definition of Done

```sh
bun install --frozen-lockfile
bun run check
bun x playwright install --with-deps chromium
bun run test:browser
bun run build:all
bun scripts/smoke-build.ts
```

- Giữ `.bun-version`, lockfile và API/protocol docs đồng bộ.
- Case lỗi có test thật tại boundary, không chỉ mock success path.
- Không log parser payload, credentials hoặc dữ liệu chat trong diagnostic lỗi.
- Consent hiển thị recipient + text chính xác; unknown/observed không cho phép tự replay.
- TUI update không xóa nháp/cursor/confirmation; có plain mode.
- Chứng minh artifact host thực thi được; Linux cần hosted/native Linux validation riêng.
- Không đưa dữ liệu tài khoản thật, token, HAR, ảnh chat hoặc thư mục profile vào repo/artifact công khai.
- PR phải ghi rõ thay đổi storage, permission, wire compatibility, bằng chứng và phần chưa test.

## Backlog ưu tiên trước stable release

1. **P1 — Chốt semantics token persistence failure:** atomic rename không fsync; revocation lỗi lưu có thể còn trên disk và xuất hiện lại sau restart. Cần credential-store transaction/fault-injection design, không che HTTP 500 hoặc tự xóa credentials. Hiện đóng session/deny trong RAM và yêu cầu sửa storage + retry thành công.
2. **P1 — Bằng chứng vận hành:** hosted Linux/Windows checks, manual real-Messenger checklist với người tham gia đồng ý, 30–60 phút lifecycle/background observation. Không gửi tự động tới người thật để làm soak.
3. **P1 — Giới hạn resource/backpressure end-to-end:** HTTP subscriber cap/frame caps có sẵn; native clients, aggregation size và stdout/socket queued bytes cần stress tests và budget tổng thể.
4. **P2 — Tách trách nhiệm:** credential store, approval state machine, event hub, route registry khỏi `daemon.ts` bằng các PR nhỏ sau khi behavior được khóa bằng tests; không rewrite nguyên khối.
5. **P2 — Runtime contract tests:** validate SDK/API data, extension boundary schema drift; nghiên cứu checkJs/JSDoc cho extension thay vì tuyên bố TS strict đã bao phủ JS.
6. **P2 — Accessibility/UX:** test terminal IME/Vietnamese paste, small viewport, no-colour/high-contrast/plain mode và screen reader; đặc biệt bất kỳ paste newline nào không được tạo send consent ngầm.
7. **P2 — Release discipline:** review LICENSE/NOTICE inventory, artifact checksums bao phủ thêm extension/SDK, provenance/signing và upgrade/rollback checklist; publish chỉ sau duyệt rõ ràng.

Không thêm arbitrary scoring hoặc gắn nhãn “enterprise-grade” khi chưa có tiêu chí đo lường và bằng chứng độc lập.

## Validation record

Kết quả mới nhất được ghi trong [checkpoint review](../plans/review-checkpoint.md). Record ổn định cũ nằm trong [checkpoint stabilization](../plans/stability-build.md); không lấy pass của build cũ làm bằng chứng cho build mới.
