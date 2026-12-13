# Đài Gió Ấm — Web Radio Miễn Phí Cho Người Lớn Tuổi

Ứng dụng web PWA nghe đài phát thanh Việt Nam miễn phí, thiết kế theo **Mẫu 2 (Đài Gió Ấm Hoài Niệm)** tối ưu sâu cho **iPhone (iOS Safari)** và **điện thoại Android (Chrome)**:

- **3 nút Multimedia cỡ lớn & giãn cách 20px:** Hỗ trợ chuyển đổi trực tiếp giữa kiểu **3 nút hàng ngang** và **2 tầng siêu rộng** ngay trên mặt đài.
- **3 băng tần quen thuộc:**
  - `FM`: VOV Giao Thông Hà Nội / TP.HCM / Mê Kông, VOV1, VOV2, VOV3, Hải Phòng.
  - `AM`: VOV1 (AM), VOV2 (AM), VOV4, VOV5, RFI Tiếng Việt, Đài Chân Lý Á Châu.
  - `Giải trí`: Kết hợp cả **kênh phát trực tiếp 24/7** (`Bolero Nhạc Xưa`, `Chạm Radio`, `XONE FM`) và **kênh phát liên tục từ kho Archive.org** (`Cải Lương & Tân Cổ`, `Đọc Truyện Đêm Khuya VOV`, `Kinh Phật & Tịnh Tâm`) — tự động chuyển bài tiếp theo và nhớ vị trí đang nghe.
- **Tối ưu nghe nền & khóa màn hình:** Dùng thẻ `<audio>` chuẩn kết hợp Media Session API, hẹn giờ ngủ theo mốc thời gian thực (`15 / 30 / 60 phút`), phát hiện mở trong Zalo/Facebook, chế độ Ban đêm dịu mắt, cỡ chữ `To / Rất to`, đọc tên kênh tiếng Việt.

---

## 1. Chạy thử ngay trên máy tính (không cần cài Node.js)

Tại thư mục `d:\antigravity\radio`, mở terminal và chạy:

```bash
python -m http.server 8080
```

Sau đó mở trình duyệt vào `http://localhost:8080` (hoặc mở qua IP mạng LAN trên điện thoại cùng Wi-Fi để bấm thử trực tiếp).

---

## 2. Triển khai miễn phí 100% lên Cloudflare Pages

1. Đẩy thư mục dự án lên một GitHub repository.
2. Vào **Cloudflare Dashboard → Workers & Pages → Create → Pages → Connect to Git**.
3. Chọn repository vừa tạo:
   - **Build command:** *(để trống)*
   - **Build output directory:** `/` *(hoặc `.`)*
4. Bấm **Save and Deploy** — sau ~30 giây sẽ có trang HTTPS miễn phí băng thông không giới hạn.

> [!TIP]
> Toàn bộ các đài mặc định trong `stations.json` hiện đã dùng link HTTPS + CORS trực tiếp nên chạy ngay không cần Worker. Nếu sau này bạn thêm đài tỉnh chỉ có link `http://` hoặc bị chặn CORS trên Android, chỉ cần deploy thêm thư mục `worker/` lên Cloudflare Worker (miễn phí 100.000 request/ngày), điền domain Worker vào `proxyBaseUrl` trong `stations.json`, và bật `"needsProxy": true` cho đúng đài đó.

---

## 3. Cập nhật danh sách đài & tự động kiểm tra link sống/chết

- Sửa danh sách kênh trực tiếp trong `stations.json`.
- Chạy kiểm tra thủ công toàn bộ nguồn phát bất cứ lúc nào:

```bash
python scripts/check_streams.py
```

- File `.github/workflows/check-streams.yml` sẽ tự chạy hằng ngày lúc 06:00 sáng (giờ VN) trên GitHub Actions và tự báo nếu có kênh nào bị hỏng link.

---

## 4. Checklist kiểm thử máy thật trước khi gửi ông bà dùng

1. **iPhone Safari & sau khi "Thêm vào MH chính":** Bấm phát một kênh → khóa màn hình 15 phút → kiểm tra tiếng vẫn chạy đều, màn hình khóa hiện tên đài + tần số + logo, nút Chuyển kênh/Dừng ngoài màn hình khóa hoạt động.
2. **Hẹn giờ ngủ trên iPhone:** Đặt hẹn giờ rồi khóa màn hình → xác nhận hết giờ đài tự tắt hoàn toàn.
3. **Android Chrome & PWA:** Kiểm tra phát mượt cả kênh HLS (`.m3u8`) lẫn kênh MP3, thanh thông báo có đủ nút điều khiển, rung nhẹ khi chạm nút.
4. **Mở thử link từ trong Zalo:** Xác nhận hiện rõ tấm thẻ cảnh báo hướng dẫn mở bằng Safari/Chrome.
5. **Chuyển Wi-Fi ↔ 4G:** Đang nghe thì tắt Wi-Fi chuyển sang 4G → xác nhận hiện *"Mất mạng — đang tự nối lại..."* rồi tự phát lại.
