# Quy tắc tạo tường

Đã duyệt: đọc tường và nhận cửa. Các quy tắc này để đọc bản vẽ và dựng lại hình, không phải kiểm tra kết cấu.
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

### Tường gạch mất nét mặt trong

Khi bản vẽ có đủ nét gạch 110 và khe hở nhưng nét mặt trong của khung gỗ bị mất hoặc chỉ còn vài mẩu:

1. Khung gỗ có hatch (không phải `ANSI32`, trên layer tường như `A-WALL-PATT`) dày 90: lấy mép hatch làm nét mặt trong.
2. Không có hatch, mà tường ngoài có đúng kiểu gạch 110 + khe hở 50: thêm khung gỗ 90 phía trong nhà. App hỏi riêng từng
   tường trong Warning notes. `Yes` thì giữ khung gỗ, `No` thì dựng đúng như nét vẽ, dày 160.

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

- Có nét tường ở đâu thì dựng tường ở đó, đúng chiều dài nét vẽ.
- Mọi chỗ đứt nét đều là khoảng trống, dù hẹp, rộng đúng như bản vẽ. App không tự nối hai đoạn tường.
- Khoảng trống nào là cửa thì xét theo mục 7.
- Nếu một mặt tường vẫn được vẽ liền, chỉ mặt kia mất nét, thì tường vẫn liền (nét kia bị che).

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

- Mọi phần gỗ (khung gỗ tường ngoài và tường gỗ trong nhà) dùng một màu xám, giống nhau ở chế độ thường và See-through Wall & Roof.
- Ở chế độ See-through Wall & Roof, mọi lớp tường đều nhìn xuyên được, kể cả gỗ.
- Mặt bằng 2D tô mọi tường một màu xám trong, thấy được lưới bên dưới.

## 7. Cửa (đã duyệt)

### Thứ tự xét duyệt cửa

Mỗi khoảng trống trên đường tường được xét lần lượt từ bước 1. Đúng ở bước nào thì nhận theo bước đó, không xét tiếp.

| Bước | Trên bản vẽ | Kết quả |
| --- | --- | --- |
| 1 | Có text layer `GENERIC-OPENING` kề bên | Cửa đi hoặc cửa sổ, theo tên trên text |
| 2 | Trống 450 tới 3000, có block cửa | Cửa đi hoặc cửa sổ, theo layer của block |
| 3 | Trống tới 6500, block cửa đi phủ ít nhất 90% | Cửa garage hoặc cửa trượt lớn |
| 4 | Một mặt tường vẫn vẽ liền | Tường liền |
| 5 | Trống tới 1200, không có text và block | Lối đi, có tường phía trên |
| 6 | Trống trên 1200, không có text và block | Khoảng hở từ sàn tới đỉnh tường |

- Tường vẽ liền mà có block cửa nằm đè từ 300 trở lên: vẫn là cửa.
- Bước 1: "kề bên" là text cách khoảng trống không quá 1500. Mỗi text dùng cho một khoảng trống, gần nhất trước.
- Bước 1: tên bắt đầu bằng `W` là cửa sổ; `D`, `SD`, `GD` là cửa đi.
- Bước 2 và 3: layer có tên chứa `DOOR` là cửa đi; chứa `WINDOW`, `GLAZ`, `WIN` hoặc `WIND` là cửa sổ.
- Bước 5: trống dưới 450 vẫn để hở tới đỉnh tường, không nối lại, như mục 3.
- Text không tìm được khoảng trống nào: app báo để kiểm tra, không tự đục tường.

### Thứ tự lấy kích thước

1. Text trên layer `GENERIC-OPENING`, ví dụ `W1, 1.0H, 1.2W`: tên W1, cao 1000, rộng 1200. Số tính bằng mét.
   Text chỉ có một con số từ 450 tới 6500, ví dụ `820`: cửa đi không tên, rộng 820 mm. App báo lại số cửa đọc kiểu này.
   Kiểu ký hiệu tên ở trên, số ngay dưới tên, số viết xoay 90° bên cạnh: `W07`, `1810`, `1200` là cửa W07, rộng 1810,
   cao 1200. `SILL @1000` gần đó là đáy cửa cao 1000 so với mặt sàn, nên đỉnh cửa ở 2200. Mỗi `SILL` đi với cửa sổ
   gần nhất. File làm mất góc xoay của số cao thì app nhận theo vị trí: bên phải, dưới tên. Có cả sill và chiều cao trong text thì ưu tiên text, elevation lệch quá 50 thì app báo lại.
2. Bảng `DOOR SCHEDULE` hoặc `OPENING SCHEDULE`, tra theo tên cửa (`W1`, `D02`, `SD01`, `GD1`).
3. Cỡ ghi trong tên block, ví dụ `820 x 2400`.
4. Số mặc định, ghi "assumed": cửa đi bệ 0, đỉnh 2100; cửa sổ bệ 900, đỉnh 2100.

- Text cùng kiểu trên layer khác, ví dụ `A-GLAZ-IDEN` hay `A-DOOR-IDEN`: không tự tạo cửa, nhưng cho tên và kích thước của
  cửa đã nhận theo block.
- `W1` và `W1'` là hai cửa khác nhau.
- Text có ghi bề rộng thì ưu tiên khoảng trống kề bên có bề rộng gần đúng số đó (chênh tới 100).
- Text và bảng ghi khác nhau: dùng số trên text và báo lại.
- Bề rộng luôn dựng theo nét tường trên mặt bằng. Khoảng trống rộng hơn số ghi là bình thường, vì còn phần khung cửa.
- Chỉ báo lại khi khoảng trống hẹp hơn số ghi quá 50, hoặc rộng hơn quá 100.
- Biết chiều cao cửa sổ mà không biết bệ: giữ đỉnh cửa, trừ chiều cao cửa để ra bệ.
- Cửa đi trong nhà cao 2400 thì đỉnh cửa sổ mặc định cũng theo 2400.

### Kiểm tra với elevation

- Elevation là các block có tên kết thúc bằng `_E1` tới `_E8`.
- Sau khi nhận cửa, dùng elevation để kiểm tra lại vị trí và đỉnh cửa.
- Có elevation thì đỉnh cửa lấy theo elevation, thay cho số mặc định.
- Vị trí lệch quá 50, hoặc đỉnh cửa lệch quá 50 so với số ghi, thì báo lại.

- App tự tìm elevation thuộc mặt nào của nhà, bằng cách so vị trí, bề rộng và tên cửa. Cần khớp ít nhất 2 cửa, hoặc 1 cửa
  khớp cả tên. Không xác định được thì không dùng elevation đó và báo lại.

### Nhớ cửa đã chỉnh trong app

- Loại, cao, bệ, đỉnh và vị trí đã chỉnh được lưu trong trình duyệt trên máy này, theo tên file. Mở lại file thì app áp lại và báo.
- `Back to the drawing` xóa số đã lưu của cửa đó.
- Bản vẽ mới ghi loại hoặc kích thước khác ở cửa đã chỉnh: dùng bản vẽ và báo lại.
- Cửa đã dời chỗ hoặc đổi bề rộng trên bản vẽ: không áp số cũ và báo lại.

### Warning notes

- Mọi điều app phải đoán hoặc cần xác nhận nằm trong mục `Warning notes`, có đếm số mục chưa kiểm tra.
- Bấm vào ghi chú nào thì phần liên quan sáng lên màu cam trong 3D và 2D, kể cả khi bị che.
- Mọi ghi chú chỉ có `Yes` hoặc `No`. Mẩu tường đứng riêng chọn `No` thì app bỏ mẩu đó ra.
- Con số app giả định (cao tường, độ dốc mái, cao mái, đơn vị bản vẽ): số đúng thì `Yes`; chọn `No` thì hiện ô
  để điền số đúng.
- Khoảng trống không có text hay block cửa: app hỏi riêng từng chỗ có phải cửa không. `Yes` thì thành `Door` như các
  cửa khác, chỉnh loại, kích thước, vị trí như nhau. `No` thì bỏ cửa, chỗ đó để trống tới đỉnh tường.
- Bề rộng trong text khác bề rộng trên bản vẽ: app hỏi riêng từng cửa. `Yes` thì dựng theo bản vẽ, `No` thì bỏ cửa và
  lấp chỗ đó thành tường.
- Cửa, cửa sổ chọn `No` thì có nút để chọn từng cái và sửa kích thước hay vị trí.
- Bấm `Save` ở cuối danh sách thì app mới nhớ câu trả lời và dựng lại model và bản vẽ.
- Câu trả lời được nhớ theo tên file và lưu trong dự án.

### Tường quanh cửa

- Phía trên cửa và phía dưới cửa sổ vẫn có tường, cùng loại và cùng các lớp với tường hai bên.
