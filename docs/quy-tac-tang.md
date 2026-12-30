# Quy tắc nhà nhiều tầng

Mỗi bản vẽ DXF là một tầng. App đọc riêng từng bản vẽ theo các quy tắc tường, cửa, mái và sàn, rồi chồng các tầng lên nhau.
Nhà chỉ có một bản vẽ thì dựng như cũ. Đơn vị: mm.

## 1. Bản vẽ nào là tầng nào

Thứ tự từ dưới lên: `BM3`, `BM2`, `BM1`, `LGF`, `GF`, `UGF`, `L1`, `L2`, `L3`... tới `L6`.

1. Theo tên file, ví dụ `House_GF.dxf`, `House First Floor.dxf`.
2. Tên file không nói thì theo chữ trong bản vẽ, ví dụ `GROUND FLOOR PLAN`.
3. Không chắc, hoặc hai bản vẽ ra cùng một tầng: app hiện bảng để chọn. Mỗi tầng chỉ nhận một bản vẽ.

Chọn lại lúc nào cũng được bằng nút **Change storeys** trong **Project properties**.

## 2. Canh các tầng thẳng nhau

- App canh theo tường ngoài của tầng trên và tầng dưới, và báo bao nhiêu phần tường nằm ngay trên nhau.
- App canh sai: bấm **Line up L1 with GF** trong **Project properties**, bấm một góc nhà ở tầng trên, rồi bấm đúng góc đó ở tầng dưới.
- Bản vẽ bị xoay so với tầng kia thì app chưa canh được.

## 3. Cao độ sàn tầng trên

1. Theo cao độ ghi trong bản vẽ (`Floor RL` hoặc mặt đứng).
2. Không có thì lấy chiều cao tường tầng dưới cộng 300, và báo trong **Warning notes** để điền số đúng.

Tầng trệt là 0. Tầng hầm có cao độ âm.

## 4. Cửa nằm ở cả 2 tầng

Hai cửa cùng nằm trên một tường ngoài và thẳng hàng nhau:

1. Cửa cao hơn tầng của nó, hoặc hai cửa cùng tên: dựng thành **một cửa**, từ sill ở tầng dưới tới head ở tầng trên, chỉ đếm một lần.
   Chọn No trong **Warning notes** thì tách thành hai.
2. Hai cửa có tên khác nhau: là hai cửa.
3. Còn lại: app hỏi. Chưa trả lời thì là hai cửa.

Khi sửa một cửa như vậy, sill tính từ sàn tầng dưới, head tính từ sàn tầng trên. Dời cửa thì cả hai tầng dời theo.

## 5. Sàn và mái

- Sàn tầng trên theo bản vẽ, không có thì theo đường bao tường của tầng đó. Sàn tầng trên không có rebate.
- Chỗ ghi `VOID` chưa được cắt, app chỉ báo.
- Mái của bản vẽ nào đặt trên tường của tầng đó.

## 6. Lưu và xuất

- Lưu luôn là một file `.hctresid.json`, có đủ mọi bản vẽ và mọi thay đổi.
- DWG đặt mặt bằng các tầng cạnh nhau. PDF có một trang cho mỗi tầng.
