# Quy tắc tạo tường

Đã duyệt cho bước đầu: đọc tường. Bước nhận cửa chưa duyệt. Các quy tắc này để đọc bản vẽ và dựng lại hình, không phải kiểm tra kết cấu.
Đơn vị: mm.

## 1. Các loại tường

Các lớp ghi từ ngoài vào trong.

| Loại | Tổng bề dày | Lớp ngoài | Khe hở | Lớp trong | Nhận khi bề dày từ |
| --- | --- | --- | --- | --- | --- |
| Hebel, khung gỗ | 200 | Hebel 75 | 35 | Khung gỗ 90 | 195 tới 220 |
| Hebel, khung gỗ | 215 | Hebel 75 | 50 | Khung gỗ 90 | 195 tới 220 |
| Full brick (gạch đặc) | 230 | Gạch 230 | Không | Không | 225 tới 234 |
| Gạch, khung gỗ | 240 | Gạch 110 | 40 | Khung gỗ 90 | 235 tới 255 |
| Gạch, khung gỗ | 250 | Gạch 110 | 50 | Khung gỗ 90 | 235 tới 255 |
| Gạch đôi | 270 | Gạch 110 | 50 | Gạch 110 | 265 tới 275 |
| Tường ngoài khác | Trên 100 | Một lớp trơn, phần còn lại | Không | Khung gỗ 90 | Các số còn lại |
| Tường trong nhà, khung gỗ | Tới 100 | Khung gỗ | Không | Không | 65 tới 100 |
| Tường trong nhà khác | Theo bản vẽ | Một lớp trơn | Không | Không | Trên 100, trừ full brick và gạch đôi |

- Bề dày gạch, Hebel và khung gỗ giữ nguyên; khe hở là phần còn lại. Ví dụ tường 245 có khe hở 45.
- Tường ngoài từ 100 trở xuống giữ một lớp.
- Full brick là gạch đặc suốt bề dày, không có khe hở và không có khung gỗ.
- Full brick và gạch đôi nhận như nhau ở ngoài và trong nhà, vì hai bên giống nhau.

## 2. Nhận ra tường

### Đọc nét nào trong file

Theo thứ tự ưu tiên:

1. **Layer `GENERIC-WALL`**: mọi line và polyline trên layer này là nét tường.
2. **Khi file không có layer `GENERIC-WALL`**: layer có tên chứa một trong các cụm sau.
   - `-WALL`, `-BRICK`, `-HEBEL`, `-STUD`, `-PARTITION`, `-MASONRY`, `-CLADDING`, `-BLOCKWORK`
   - `INTERNAL WALL`: tường trong nhà
   - `EXTERNAL WALL`: tường ngoài
3. **Khi cũng không có các tên trên**: layer có tên đúng là `WALL`, `WALLS` hoặc `BRICK`. App báo đã dùng layer nào để người
   dùng kiểm tra.
4. Không có tên nào ở trên: app hỏi người dùng layer nào là tường, không tự đoán.

Thông báo ở bước 3 ghi tên layer và số nét đã đọc, ví dụ: "Walls read from layer WALLS (124 lines). Please check."

Ở bước 2, bỏ qua layer có tên chứa HATCH, PATT, TAG, TEXT, DIM hoặc NOTE, vì đó là hatch và ghi chú, không phải nét tường.

Tên layer không phân biệt chữ hoa, chữ thường. Dấu cách quanh dấu gạch không tính (`- HEBEL` như `-HEBEL`), dấu `_` tính như
dấu cách (`INTERNAL_WALL` như `INTERNAL WALL`). Layer từ file xref cũng tính, ví dụ `TEN-FILE|GENERIC-WALL`.

### Nhận ra tường gạch

- Hatch **`ANSI32`** trên layer **`GENERIC-WALL`** là gạch. Phải đúng cả mẫu hatch lẫn layer.
- Bề dày lớp gạch lấy theo vùng hatch: 110 là một lớp gạch, 230 là full brick, hai vùng 110 là gạch đôi.
- Hatch được ưu tiên hơn bảng ở mục 1. Tường không có hatch này thì vẫn tra bảng theo tổng bề dày.

### Các con số

| Quy tắc | Giá trị |
| --- | --- |
| Số nét song song ít nhất | 2 |
| Bề dày tường nhỏ nhất | 65 |
| Bề dày tường lớn nhất | 400 |
| Chiều dài tường | Đúng theo bản vẽ, không có mức ngắn nhất |
| Nét nhô ra ngoài mặt tường bị bỏ nếu ngắn hơn | 600 |

- Đoạn tường ngắn vẫn được dựng đúng chiều dài. Ví dụ hai cửa kề nhau chỉ còn 110 tường ở giữa thì dựng đúng 110.
- Đoạn ngắn hơn bề dày của nó lấy hướng và bề dày theo tường thẳng hàng hai bên.
- Đoạn ngắn hơn 250 đứng riêng, không chạm tường hay cửa nào: vẫn dựng, nhưng đánh dấu để người dùng kiểm tra.

## 3. Khoảng trống giữa các đoạn tường

### Bước đầu: chỉ dựng theo nét tường

- Có nét tường ở đâu thì dựng tường ở đó, đúng chiều dài nét vẽ.
- Chỗ không có nét tường là một khoảng trống (opening), hở từ sàn tới đỉnh tường, rộng đúng như bản vẽ.
- Chưa phân biệt cửa đi, cửa sổ hay lối đi, và chưa dựng tường phía trên hay phía dưới khoảng trống.
- Mọi chỗ đứt nét đều để trống, dù hẹp. App không tự nối hai đoạn tường.
- Nếu một mặt tường vẫn được vẽ liền, chỉ mặt kia mất nét, thì tường vẫn liền (nét kia bị che).

### Bước sau: nhận cửa (chưa duyệt)

Dùng block cửa và bảng cửa để biết khoảng trống nào là cửa đi, cửa sổ hay lối đi, rồi dựng phần tường phía trên và dưới cửa.

## 4. Chiều cao

Lấy số theo thứ tự: bảng cửa, rồi chữ ghi trên bản vẽ, rồi mới tới số mặc định.
Chỗ nào dùng số mặc định thì app phải ghi rõ là "assumed" (giả định).

| Quy tắc | Giá trị |
| --- | --- |
| Cao tường | Cao độ trần trừ cao độ sàn |
| Cao tường chấp nhận được | 2100 tới 4500 |
| Cao tường mặc định | 2700 |
| Đỉnh cửa mặc định (bước nhận cửa) | 2100 |
| Bệ cửa sổ mặc định (bước nhận cửa) | 900 |

## 5. Góc tường

- Góc chữ L: kéo tới mặt ngoài của tường kia.
- Giao chữ T: dừng ở mặt gần nhất của tường kia.
- Chỗ hai tường cắt nhau: tường dài hơn chạy liền thành một tường, tường ngắn hơn kết thúc ở mép tường dài.
  Chiều dài tính suốt cả đường tường, qua mọi chỗ cắt.

## 6. Màu

- Mọi phần gỗ (khung gỗ tường ngoài và tường gỗ trong nhà) dùng một màu xám, giống nhau ở chế độ thường và See-through walls.
- Ở chế độ See-through walls, mọi lớp tường đều nhìn xuyên được, kể cả gỗ.
- Mặt bằng 2D tô mọi tường một màu xám trong, thấy được lưới bên dưới.
