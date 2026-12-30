# Quy tắc tạo mái

Đã duyệt. Các quy tắc này để đọc bản vẽ và dựng lại hình, không phải kiểm tra kết cấu.
Đơn vị: mm, độ dốc tính bằng độ.

## 1. Đọc gì trong file

| Thứ cần đọc | Trên bản vẽ |
| --- | --- |
| Nét mái | Line và polyline trên layer `GENERIC-ROOF` |
| Vùng mái | Hatch trên layer `GENERIC-ROOF`, kiểu `ANSI31`, màu 11. Phải đúng cả ba |
| Độ dốc | Text có số kèm dấu `°`, ví dụ `11°`, nằm trong vùng mái |
| Hướng dốc | Mũi tên cạnh text độ dốc |
| Cao độ và kiểm tra | Elevation, là các block có tên kết thúc bằng `_E1` tới `_E8` |

- Màu 11 tính cả khi hatch để màu ByLayer và layer có màu 11.
- Hatch trên `GENERIC-ROOF` nhưng khác kiểu hoặc khác màu: không dùng làm vùng mái, app báo lại.

## 2. Thứ tự xét duyệt mái

Xét lần lượt từ bước 1. Đúng ở bước nào thì dựng theo bước đó.

| Bước | Trên bản vẽ | Kết quả |
| --- | --- | --- |
| 1 | Có hatch vùng mái | Mỗi vùng hatch là một mặt mái, dốc theo text `°` và mũi tên của vùng đó |
| 2 | Chỉ có nét mái, không có hatch | Mỗi ô khép kín giữa các nét là một mặt mái, hướng dốc theo mục 3 |
| 3 | Không có layer `GENERIC-ROOF` | Dùng layer có tên chứa `ROOF`, xét như bước 2, và báo đã dùng layer nào |
| 4 | Không có gì về mái | Không dựng mái, app báo lại |

- Bước 1: phần mái có nét khép kín nhưng không có hatch thì xét tiếp theo bước 2.
- Bước 3: bỏ qua layer có tên chứa HATCH, PATT, TEXT, ANNO hoặc DIM.

## 3. Độ dốc và hướng dốc

Lấy độ dốc theo thứ tự:

1. Text `°` nằm trong vùng mái.
2. Đo trên elevation.
3. Text có chữ `ROOF` hoặc `PITCH` kèm số độ, ví dụ `ROOF PITCH 22.5°`, dùng chung cho cả mái.
4. Không có số nào ở trên: giả định **22.5°**, ghi "assumed".

- Mũi tên chỉ về phía thấp, theo chiều nước chảy.
- Không có mũi tên: mặt mái dốc từ đường giao giữa hai mặt mái (chỗ cao) xuống phía tường ngoài (chỗ thấp). App báo lại
  số mặt mái dùng hướng giả định.
- Text `°` không nằm trong vùng mái nào: app báo để kiểm tra.

### Chỉnh độ dốc trong app

- Bấm vào một mặt mái để chỉnh độ dốc, từ 0° tới 75°.
- `Whole roof`: đổi mọi mặt của mái đó đang có cùng độ dốc. `This face`: chỉ đổi mặt đang chọn.
- Sau khi đổi, nếu các mặt không còn gặp nhau ở nét chung quá 50 thì app báo lại.
- Độ dốc đã chỉnh được lưu trong trình duyệt trên máy này, theo tên file. Mở lại file thì app áp lại và báo.
- `Back to the drawing` xóa số đã lưu.
- Bản vẽ mới ghi độ dốc khác ở mặt đã chỉnh: dùng bản vẽ và báo lại. Mặt mái đã đổi hình: không áp số cũ và báo lại.

## 4. Cao độ

Lấy cao độ mép mái và nóc theo thứ tự:

1. Elevation.
2. Mặt mái tại đường tường cao hơn đỉnh tường 150, giống HCT-ResiD, tính ở chỗ mái thấp nhất trên tường, ghi "assumed". Phần eave nhô ra dốc xuống tiếp, có thể thấp hơn đầu tường. Nóc tính từ độ dốc.

- Mái vẽ thành tấm phẳng không có bề dày, giống HCT-ResiD. Tấm nằm đúng tại mặt mái nói trên.
- Phần đua ra ngoài tường lấy đúng theo nét mái, không dùng số mặc định.
- Hai mặt mái kề nhau phải gặp nhau ở nét chung. Không gặp nhau thì app báo lại, không tự sửa độ dốc.

### Parapet wall: bịt chỗ hở giữa tường và mái

- Tường không kéo cao lên, giữ đúng chiều cao tường.
- Chỗ hở phía trên tường ngoài, ở đầu hồi và ở phía cao của mái một dốc, được bịt kín bằng một cấu kiện riêng tên Parapet wall.
- Parapet wall dừng dưới tấm mái 20 để nét tường không lộ lên mặt mái.
- Parapet wall có đủ các lớp như tường bên dưới, cùng vật liệu, bề dày và khe hở giữa các lớp, chạy liền qua phía trên cửa và khoảng trống.
- Phía mép mái: chỉ bịt khi mép mái cao hơn đỉnh tường từ 200.
- Mép mái cách tường quá 1200 là mái hiên, không bịt.
- Tường trong nhà dừng ở trần.

- Ở chế độ See-through Wall & Roof, mái cũng nhìn xuyên được như tường.

## 5. Kiểm tra với elevation

- App tìm elevation thuộc mặt nào của nhà theo cách đã dùng cho cửa.
- Độ dốc lệch quá 1°, hoặc cao độ lệch quá 50, thì báo lại.
- Text và elevation ghi độ dốc khác nhau: dùng số trên text và báo lại.
