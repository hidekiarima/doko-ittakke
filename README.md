# どこ行ったっけ？（doko-ittakke）

**公開ページ: https://hidekiarima.github.io/doko-ittakke/**

> **doko-ittakke** is a KML viewer for browsing years of GPS logs by date — and searching them by place. Open the folder where your GPSLogger for Android backups pile up, flip through days, or draw a circle on the map to find *when* you were there.

あの日、どこへ行ったっけ？を、GPSログのフォルダごと検索できるKMLビューアです。

![画面イメージ（合成データ）](docs/screenshot.png)

ふつうのKMLビューアはファイルを1つ開いて眺めるだけですが、これは違います。

- **複数日を行ったり来たり**：フォルダ内のKML／ZIPを日付順に並べ、前／次ボタンや日付リストで何年分でもさかのぼれます
- **行った地域で絞り込んで検索**：地図上で円を指定すると、その範囲を通った日付を洗い出せます。日付範囲との組み合わせも可能です。「あの店に行ったの、いつだっけ？」が分かります
- その日の軌跡は**移動／停止の区間**に自動で分かれ、停止した場所の名前も表示されます

想定している使い方は、Androidの [GPSLogger for Android](https://github.com/mendhak/gpslogger) のバックアップ機能で作られたGPSログです。同じフォルダに日付ごとのZIP（またはKML）がどんどん追加されていく形式のログを、そのフォルダごと開いて見るのに向いています。

## 使い方

Chromeで [公開ページ](https://hidekiarima.github.io/doko-ittakke/) を開いてください（フォルダを開く機能のためChrome前提です）。

1. 「フォルダを開く」ボタン、またはフォルダのドラッグ＆ドロップで、GPSログのフォルダを開きます
2. 左端の日付リスト、その右の区間リスト、地図上の軌跡が表示されます。開いた直後は最も新しい日付が表示されます
3. 上部の「前／次」ボタンやキーボードの左右キーで日付を移動できます
4. 検索パネルで開始日／終了日を指定したり、「範囲指定モード」で地図上をドラッグして円を指定したりして、「検索開始」を押すと、該当する日付がリストに表示されます

スマホ／タブレットではフォルダ丸ごとは開けないため、「ファイルを開く」からKML／ZIPを1つ選んで表示してください。

### 画面の見方

- 軌跡の色は移動／停止で分かれていて、左下で色の組み合わせを選べます
- 区間リストをクリックすると該当部分が強調されます（もう一度クリックで解除。地図の表示領域は変わりません）
- 軌跡にマウスオーバーすると、最も近い記録点の日時が表示されます
- 地図は右下で切り替えられます（Liberty／Positron／OSM／Esri Street／地理院地図など）
- 地図と軌跡色の設定は保存され、次に開いたときもその設定で始まります

## 対応データ

- フォルダ直下の `.kml` と `.zip` が対象です（サブフォルダは見ません）
- ZIPからはKMLだけを取り出します。GPXやNMEAなど他の形式は展開しません
- 外部KMLとZIP内KMLは統合され、ファイル名＋サイズが同じものは重複として除かれます
- 日付リストの日付は、KML内の記録点の日時（日本時間）から読み取ります。1つのKMLが2日にまたがる場合は日付ごとに分けて表示され、逆に同じ日が複数のファイルにまたがる場合は1つの日付にまとめて表示されます。そのため初回の読み込みに少し時間がかかります（2回目以降は索引が効きます）。時刻の無いKMLではファイル名の `yyyymmdd` を使います
- KMLは `gx:Track` 形式（各点に時刻付き）を想定しています。時刻の無いKMLも軌跡だけは表示できます
- 時刻は日本時間で表示します
- 停止判定：半径20m以内に収まる記録点が20分以上続いた区間を「停止」とします。記録が途切れていても、前後の点が同じ場所なら停止として扱います

## プライバシー

- GPSデータはブラウザ内だけで処理され、外部に送信されません
- 停止場所名の外部問い合わせは既定でオフです。区間リスト上部のチェックボックスでオンにした場合のみ、停止地点の座標を [OpenStreetMap Nominatim](https://nominatim.openstreetmap.org/) に送信します（オンにする際に警告が表示されます）。結果はブラウザ内にキャッシュされます
- 走査した軌跡の索引、地図と色の設定、過去に開いたフォルダの一覧は、ブラウザのIndexedDBに保存されます。サーバーには何も保存されません

## 地図とクレジット

地図タイルは要インターネット接続です。

- Liberty / Positron: © [OpenFreeMap](https://openfreemap.org) © [OpenMapTiles](https://www.openmaptiles.org/) © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors
- OSM: © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors
- Esri Street / グレー: Tiles © Esri
- 地理院地図: [地理院タイル](https://maps.gsi.go.jp/development/ichiran.html)

## ローカルで動かす

Windowsでは `start.bat` をダブルクリックすると、PowerShellの簡易サーバーが起動してブラウザで http://localhost:18765 が開きます（使用中なら自動で次のポートを使います）。止めるときはサーバーのウィンドウで Ctrl+C を押してください。

Pythonがある環境では、このフォルダで `py -m http.server 8000` でも構いません。

### ファイル構成

- `index.html` … 画面
- `core.js` … KML/ZIP解析・停止判定・検索のロジック
- `app.js` … UI・地図・IndexedDB
- `start.bat` / `serve.ps1` … Windows用ローカルサーバー

## ライセンス

[MIT License](LICENSE)
