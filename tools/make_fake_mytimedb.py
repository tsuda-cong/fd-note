# 「MyTime から取り込む」機能の動作確認用に、架空の .mytimedb（SQLite）を作るスクリプト。
# 中身はすべて架空。実在の氏名・住所や、実際の .mytimedb はリポジトリに入れないこと。
#
# 使い方: python make_fake_mytimedb.py <出力ファイル.mytimedb>
#
# 含めているもの（取り込み処理の確認用）:
#   - 町名一覧と一致する住所（枚方市・交野市）と、一致しない住所、町名データのない市
#   - 座標なし（0）、削除済みの訪問先、記録のない訪問先、レッスンだけの訪問先
#   - 訪問・再訪問・レッスン・未知の種類、時刻が 00:00 の記録、配布した出版物
#   - 奉仕時間（0分以下を含む）、Hours 以外の時間（LDC）、プラス・マイナスの調整、時間以外の調整
#   - 取り込まない表（区域・写真・まとめて配布）

import sqlite3, sys, os
from datetime import datetime, timedelta, timezone

out = sys.argv[1]
if os.path.exists(out):
    os.remove(out)
db = sqlite3.connect(out)
c = db.cursor()

JST = timezone(timedelta(hours=9))
EPOCH_2001 = datetime(2001, 1, 1, tzinfo=timezone.utc)

def t(s):
    """'2026-10-05 19:00'（日本時間）→ 2001-01-01 UTC からの秒数"""
    return (datetime.strptime(s, '%Y-%m-%d %H:%M').replace(tzinfo=JST) - EPOCH_2001).total_seconds()

c.executescript('''
CREATE TABLE ZCALL (Z_PK INTEGER PRIMARY KEY, Z_ENT INTEGER, Z_OPT INTEGER, ZDELETEDCALL INTEGER,
  ZNAME VARCHAR, ZSTATE VARCHAR, ZCITY VARCHAR, ZSTREET VARCHAR, ZHOUSENUMBER VARCHAR, ZAPARTMENTNUMBER VARCHAR,
  ZLATTITUDE FLOAT, ZLONGITUDE FLOAT);
CREATE TABLE ZRETURNVISIT (Z_PK INTEGER PRIMARY KEY, Z_ENT INTEGER, Z_OPT INTEGER, ZCALL INTEGER, ZDATE TIMESTAMP,
  ZNOTES VARCHAR, ZTYPE VARCHAR);
CREATE TABLE ZPUBLICATION (Z_PK INTEGER PRIMARY KEY, Z_ENT INTEGER, Z_OPT INTEGER, ZRETURNVISIT INTEGER,
  ZTITLE VARCHAR, ZNAME VARCHAR, ZCOUNT INTEGER);
CREATE TABLE ZTIMETYPE (Z_PK INTEGER PRIMARY KEY, Z_ENT INTEGER, Z_OPT INTEGER, ZNAME VARCHAR);
CREATE TABLE ZTIMEENTRY (Z_PK INTEGER PRIMARY KEY, Z_ENT INTEGER, Z_OPT INTEGER, ZTYPE INTEGER, ZDATE TIMESTAMP,
  ZMINUTES INTEGER, ZNOTES VARCHAR);
CREATE TABLE ZSTATISTICSADJUSTMENT (Z_PK INTEGER PRIMARY KEY, Z_ENT INTEGER, Z_OPT INTEGER, ZTYPE VARCHAR,
  ZTIMESTAMP INTEGER, ZADJUSTMENT INTEGER);
CREATE TABLE ZADDITIONALINFORMATIONTYPE (Z_PK INTEGER PRIMARY KEY, Z_ENT INTEGER, Z_OPT INTEGER, ZNAME VARCHAR);
CREATE TABLE ZADDITIONALINFORMATION (Z_PK INTEGER PRIMARY KEY, Z_ENT INTEGER, Z_OPT INTEGER, ZCALL INTEGER,
  ZTYPE INTEGER, ZVALUE VARCHAR, ZNUMBER INTEGER, ZDATE TIMESTAMP, ZBOOLEAN INTEGER);
CREATE TABLE ZTERRITORY (Z_PK INTEGER PRIMARY KEY, ZNAME VARCHAR);
CREATE TABLE ZTERRITORYSTREET (Z_PK INTEGER PRIMARY KEY, ZNAME VARCHAR);
CREATE TABLE ZTERRITORYHOUSE (Z_PK INTEGER PRIMARY KEY, ZNUMBER VARCHAR);
CREATE TABLE ZPICTURE (Z_PK INTEGER PRIMARY KEY, ZDATA BLOB);
CREATE TABLE ZBULKPLACEMENT (Z_PK INTEGER PRIMARY KEY, ZCOUNT INTEGER);
''')

calls = [
    # Z_PK, 削除, 名前, 都道府県, 市, 町名以下, 番地, 部屋, 緯度, 経度
    (1, 0, '架空 一子', '大阪府', '枚方市', '香里ケ丘3丁目', '5-10', '201', 34.8, 135.65),  # 町名が一致
    (2, 0, '見本 二郎', '大阪府', '枚方市', '架空町1丁目', '2-3', '', 0, 0),                # 一致しない・座標なし
    (3, 0, '試験 三子', '大阪府', '交野市', '星田北2丁目', '4', None, 34.78, 135.66),       # 長い町名（星田北）を優先
    (4, 1, '削除 四郎', '大阪府', '枚方市', '架空台', '1', '', 0, 0),                      # 削除済み
    (5, 0, '他市 五郎', '大阪府', '寝屋川市', '架空本町', '7', '', 0, 0),                   # 町名データのない市
    (6, 0, '記録なし 六子', '大阪府', '枚方市', '', '', '', 0, 0),                          # 記録なし
]
c.executemany('INSERT INTO ZCALL VALUES (?,1,1,?,?,?,?,?,?,?,?,?)', calls)

rvs = [
    # Z_PK, 訪問先, 日時, メモ, 種類
    (1, 1, '2024-03-10 10:00', '初回の会話', 'Initial Visit'),
    (2, 1, '2025-06-01 00:00', '', 'Return Visit'),           # 00:00 → 時刻なし
    (3, 1, '2026-10-05 19:00', '第1課', 'Study'),
    (4, 1, '2026-10-19 19:00', '', 'Transfered Study'),
    (5, 2, '2023-05-01 14:00', 'あいさつ', 'Initial Visit'),
    (6, 2, '2023-06-01 15:00', '', 'Strange Type'),          # 未知の種類
    (7, 3, '2026-11-02 18:30', '', 'Study'),                 # レッスンだけ
    (8, 4, '2026-01-01 10:00', '', 'Return Visit'),          # 削除済みの訪問先
    (9, 5, '2026-09-01 11:00', '', 'Transfered Return Visit'),
]
c.executemany('INSERT INTO ZRETURNVISIT VALUES (?,2,1,?,?,?,?)', [(pk, call, t(d), n, ty) for pk, call, d, n, ty in rvs])

c.executemany('INSERT INTO ZPUBLICATION VALUES (?,3,1,?,?,?,?)', [
    (1, 1, '架空の雑誌', None, 1),
    (2, 1, None, '架空の冊子', 2),
    (3, 7, '架空のテキスト', None, 1),
])

c.executemany('INSERT INTO ZTIMETYPE VALUES (?,4,1,?)', [(1, 'Hours'), (2, 'LDC')])
times = [
    # Z_PK, 種類, 日時, 分, メモ
    (1, 1, '2026-09-03 10:00', 90, ''),
    (2, 1, '2026-09-20 10:00', 45, '架空のメモ'),
    (3, 1, '2026-10-02 10:00', 120, ''),
    (4, 1, '2026-10-15 10:00', 30, ''),
    (5, 1, '2026-11-01 10:00', 0, ''),      # 0分 → 取り込まない
    (6, 2, '2026-10-10 09:00', 150, ''),    # LDC
    (7, 2, '2026-10-20 09:00', 40, ''),     # LDC（10月合計 190分 → 3時間・端数10分）
]
c.executemany('INSERT INTO ZTIMEENTRY VALUES (?,5,1,?,?,?,?)', [(pk, ty, t(d), m, n) for pk, ty, d, m, n in times])

c.executemany('INSERT INTO ZSTATISTICSADJUSTMENT VALUES (?,6,1,?,?,?)', [
    (1, 'Hours', 202609, 20),      # 9月の最後の記録日に +20分
    (2, 'Hours', 202610, -170),    # 10月: 30分と120分を引ききり、20分が引ききれない
    (3, 'Hours', 202612, 15),      # 記録のない月 → 1日に +15分
    (4, 'Placements', 202610, 3),  # 時間以外の調整 → 件数だけ表示
])

c.executemany('INSERT INTO ZADDITIONALINFORMATIONTYPE VALUES (?,7,1,?)', [(1, '連絡メモ'), (2, '再訪問の了承')])
c.executemany('INSERT INTO ZADDITIONALINFORMATION VALUES (?,8,1,?,?,?,?,?,?)', [
    (1, 1, 1, '夕方なら在宅', None, None, None),
    (2, 1, 2, None, None, None, 1),
])

c.executemany('INSERT INTO ZTERRITORY VALUES (?,?)', [(1, '架空区域A'), (2, '架空区域B')])
c.executemany('INSERT INTO ZTERRITORYSTREET VALUES (?,?)', [(1, '架空通り'), (2, '見本通り'), (3, '試験通り')])
c.executemany('INSERT INTO ZTERRITORYHOUSE VALUES (?,?)', [(i, str(i)) for i in range(1, 6)])
c.execute('INSERT INTO ZPICTURE VALUES (1, x\'00\')')
c.executemany('INSERT INTO ZBULKPLACEMENT VALUES (?,?)', [(1, 10), (2, 5)])

db.commit()
db.close()
print('作成しました:', out)
