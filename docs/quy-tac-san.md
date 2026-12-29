# Quy tắc tạo sàn (slab)

Đã duyệt. Các quy tắc này để đọc bản vẽ và dựng lại hình, không phải kiểm tra kết cấu.
Đơn vị: mm. Cao độ RL tính bằng mét. Tên layer và tên block không phân biệt chữ hoa, chữ thường.

Mỗi mục xét lần lượt từ bước 1. Có ở bước nào thì dùng bước đó, không có thì xét bước tiếp theo.

## 1. Viền sàn

1. Line và polyline trên layer `GENERIC-Slab`.
2. Layer `GENERIC-Footing`.
3. Layer khác có tên chứa `SLAB`. App báo lại để kiểm tra.
4. Không có layer nào: lấy viền ngoài của tường, và báo lại.

- Phần nằm trong viền ngoài của tường là sàn nhà. Phần nằm ngoài là sàn ngoài trời (porch, alfresco), giữ đúng hình trên bản vẽ.
- Hai phần sàn kề nhau chỉ tách ra khi giữa chúng có bậc, hoặc cao độ khác nhau, hoặc một bên ở ngoài nhà.
- Dải hẹp dưới 300 không phải rebate thì nhập vào sàn bên cạnh.

## 2. Cao độ sàn

1. Block tên `Floor RL`, ví dụ 16.800.
2. Text có FFL hoặc RL kèm số, nằm trong vùng sàn.

## 3. Bậc hạ sàn (step down)

1. Block tên `Step Symbol - Metric`, ví dụ 85.
2. Text kiểu `85 S/D` hoặc `STEP DOWN 85`.
3. `Floor RL` bên trong trừ `Floor RL` bên ngoài (mục 2).
4. Không có gì: sàn ngoài trời mặc định thấp hơn 100, và hỏi trong Warning notes.

- Sàn chính của mỗi nhà ở mức 0, sàn bên cạnh thấp hơn theo bậc.
- Bậc và chênh lệch RL lệch nhau quá 5: dùng số của bậc, và hỏi trong Warning notes.
- Cột và tường đứng trên sàn ngoài trời bắt đầu từ mặt sàn đó.
- Hai nhà riêng biệt có RL khác nhau: cả căn nhà (sàn, tường, cửa, mái) hạ hoặc nâng theo chênh lệch `Floor RL` với nhà đầu tiên. App hỏi trong Warning notes, có ô điền số.
- Chiều cao tường, cửa và mái của mỗi nhà tính từ sàn của nhà đó.
- Tường nằm trên phần sàn trong nhà đã hạ bậc: tạm thời vẫn bắt đầu từ mức 0 (trừ lớp gạch hoặc Hebel).

## 4. Rebate (hạ mép sàn để đặt gạch)

- Tường ngoài có lớp ngoài là gạch hoặc Hebel, và có lớp trong: sàn có rebate dưới lớp ngoài. Tường cladding không có rebate.
- Mép rebate là nét sàn nằm bên trong nét sàn ngoài, ngay mép tường gỗ. Không có nét này thì lấy mép ngoài của lớp tường trong.
- Độ sâu giả định 100, ô điền số luôn hiện trong Warning notes.
- Lớp gạch hoặc Hebel bắt đầu từ đáy rebate.
- Chỗ tường giáp sàn ngoài trời: sàn ngoài chạy vào tới mép tường gỗ, gạch đứng trên sàn này, không có rebate.
- Chỗ giáp nhau đó có cửa đi: không vẽ gạch dưới cửa.
- Tường gạch chỉ có một lớp thì không có rebate.

## 5. Sửa tay trong bảng thông tin

- Lúc nạp file, app vẫn đọc theo các quy tắc trên. Bấm vào một sàn thì sửa được Thickness, Top và Level (RL).
- Top và Level đi cùng nhau: sửa một số thì số kia chạy theo.
- Sửa trong Warning notes rồi Save thì bảng chạy theo, và ngược lại. Độ dày trong Warning notes áp dụng cho tất cả các sàn.
- Material: Concrete hoặc Timber, chọn cho từng sàn. Timber vẽ như cũ, chỉ đổi sang màu gỗ.
- Xóa trống ô thì về lại số đọc từ bản vẽ.

## 6. Độ dày

Giả định 100, ô điền số luôn hiện trong Warning notes.
