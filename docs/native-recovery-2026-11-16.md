# 本機原生快取恢復與手機相容性跟進

2026-11-16。使用者要求繼續找解決方法。本輪修正先前 Mac 本機恢復工具的真實快取鍵錯誤，重新套用本機混合清單，並取得系統 MapKit 輸出的帶貼圖立體建物影像。iPhone 仍未修復或驗收。機器可讀記錄見 [本輪證據](native-recovery-2026-11-16.evidence.json)。

## 確認的本機問題與修正

既有修復計畫仍記為 applied，但原生 `ResourceManifest.pbd` 已與當時候選不同。進一步解析發現目前只有 41 筆 tileSet，SPUTNIK／FLYOVER 系列均不存在；這不是僅封套時間或 ETag 改變。defaults 中既有 CN `ShouldEnableLagunaBeach=true` 仍在。

此前由我加入的 `scripts/macos-native-repair.mjs` 也有一個錯誤：它將完整查詢字串直接用作平面快取鍵。上游 Storage 使用點分路徑，當真實參數含有 `os_version=27.3` 時，該鍵不能按實際讀取路徑取得。以 US 為主清單時，工具可能原樣返回 US 資料並忽略選定的 CN 2D 影像；以 CN 為主清單時，可能原樣返回不含國際 3D 的 CN 資料。

新增兩項完整 macOS 參數回歸，分別覆蓋 US／CN 主清單，修正前均失敗。修正只改本機恢復工具的隔離快取建構，改用相同版本上游 `Lodash.set` 的路徑寫入方式及序列化格式；未修改原作者的圖層處理、正式 Loon 執行包或 16 項選擇。

修正後兩項回歸及完整 91 項測試全部通過，0 失敗、0 跳過。測試確認 CN 2D 版本與國際 3D 同時保留，並沿用原有索引驗證及原生封套未知欄位保留檢查。

## 本機套用與驗證範圍

依既有持續套用本機修復的授權，使用原來 16 項設定準備新計畫。原生資料寫入前先備份，核對來源及候選雜湊，再以既有原子替換函式寫入。新清單有 69 筆 tileSet，其中 12 筆為 SPUTNIK／FLYOVER 記錄，涵蓋 11 種樣式，沒有失效的圖層或資源引用。

defaults 經工具重新序列化後二進位雜湊不同，但完整 plist 的標準化 XML 相同，型別與所有值一致；CN 開關前後均為 boolean true。原有參數亦逐項相同。下載沿用現有連線及正常 TLS 驗證，資料可能已被當前 Loon 正式插件處理，不能稱為未改寫的美區原始清單。

CUA 對 Maps 與 Activity Monitor 的視窗控制連續逾時，因此沒有透過其他技術控制視窗，也未宣稱 Maps 正常關閉、冷啟動或取得新的 Maps 視窗驗收。`launchctl kickstart` 未成功；之後只向已核對 UID／程式路徑的目前使用者 GeoServices 發送 SIGTERM。原生 MapKit 的唯讀請求隨後觸發 XPC 按需重啟，前後 PID 不同。最後兩份快取均符合新計畫。

新的本機備份與恢復計畫位於候選工作區 `.cache/macos-native-repair-4QRD1d`，完整資料及畫面只留本機。可用該計畫執行既有工具的 `status`／`restore`。原有舊計畫與備份未覆蓋。本輪沒有新增自動監看或定時寫入；系統將來重新下載原生配置時仍可能覆蓋修補，尚未建立長期持久性保證。

## 原生 MapKit 離屏輸出

改用 [Apple 的 MKMapSnapshotter](https://developer.apple.com/documentation/mapkit/mkmapsnapshotter)，以[相機參數](https://developer.apple.com/documentation/mapkit/mkmapsnapshotter/options/camera)及[地圖配置](https://developer.apple.com/documentation/mapkit/mkmapsnapshotter/options/preferredconfiguration)產生離屏影像，不操作 Maps 視窗，也不請求使用者定位。輸入僅為公開地標：上海外灘及紐約時代廣場。

最初未帶程式 bundle identifier 的 CLI 請求返回 MKErrorDomain 2，未列為通過。補上自有測試識別後，下列三項請求均完成並返回 1024×768 PNG：

- 外灘：平面衛星，作為國內影像對照。
- 時代廣場：舊介面 SatelliteFlyover，60 度視角。
- 時代廣場：現行 MKImageryMapConfiguration／realistic，60 度視角。

實際查看兩張紐約影像，可見有高度的建物、建物立面與衛星紋理。這是系統 MapKit API 的實際輸出，不是離線 protobuf 回放或人工繪圖；但它仍不是 Maps 應用視窗或 iPhone 實機驗收。初次失敗後同時經過服務初始化與客戶端識別補齊，未把它認定為 MapKit 的單一根因缺陷。

## 新查到的信任資產線索

[WLOC issue #172](https://github.com/Yu9191/wloc/issues/172) 及其近期回報提到，某些舊系統上的限制會隨信任資產更新而改變。這說明僅憑 iOS 版本不能保證相容，也不能將其他裝置的恢復經驗直接當成 MapKit 修復。

本機唯讀比對顯示：系統內建 CertificatePinning 規則版本 131 已含兩個 MapKit 配置主機的 AppleIssued 條件；磁碟上另有舊 PKITrustStore 資產檔，其規則版本 105 未含相同項目。磁碟上找到舊資產檔不代表它正在生效。向 trustd 查詢的 `SecTrustGetAssetVersionNumber` 為 1015、`SecTrustGetTrustStoreVersionNumber` 為 2026100900；另一個資產字串查詢不可用，沒有自行填入或推測其值。

同日重新執行原生信任評估，`configuration.ls.apple.com` 仍因 AnchorApple、鏈長及 Apple 中繼／葉標記條件失敗，Security 錯誤 -67880。該探針於驗證後主動取消，未讀 HTTP 正文。這些結果不支持把阻止資產下載當作可移除內建限制的方法；沒有更動信任、資產或更新設定。

## 手機仍欠缺的證據

本輪 usbmux 唯讀盤點為 0 台 USB、0 台網路裝置，沒有配對或鏡像操作。尚未取得使用者 iPhone 的原生請求、實際快取、信任資產版本或畫面。因此，手機是否受相同規則拒絕、是否另有設定／快取問題，以及能否經受支持的途徑採用修補配置，均未確認。

本輪對外只讀公開資料；先前準備的維護者報告仍未發送，沒有發布新 Release。

## 主專案整合核對

本輪只把本機恢復工具修正、兩項對應回歸及本輪記錄整合到主專案；候選分支的其他 Loon 相容性變更沒有帶入。根目錄原有測試加本輪兩項，共 65 項通過、0 失敗、0 跳過；上文 91 項是候選工作區的完整測試集。原有 17 份未提交文件逐位元組核對未變，正式 Loon 執行包保持原值。

從主專案根目錄查看本輪恢復計畫時，狀態目錄為 `.cache/mapkit-ios-3d-20261115/.cache/macos-native-repair-4QRD1d`。
