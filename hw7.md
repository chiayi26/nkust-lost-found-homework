# 作業 7：實體關係圖（ERD）

專題：高科大智慧失物招領平台（課堂展示原型）

本文件以實體關係圖（Entity-Relationship Diagram）向使用者展示系統內部的資料庫設計，內容包含：

1. ERD 圖（含主鍵、外來鍵與基數）
2. 組合實體（associative entity）說明，共 3 個
3. 資料字典
4. 與 hw4 類別圖、現有 `localStorage` 儲存的對應

> 原型以 `localStorage` 儲存資料（`lf_items`、`lf_secrets`、`lf_claims`、`lf_notifications`、`lf_session`）。本 ERD 是**正規化後的邏輯設計**，正式版改用關聯式資料庫時可直接對應成資料表；「與原型儲存的對應」一節說明兩者差異。

---

## 一、ERD 圖

```mermaid
erDiagram
    USER ||--o{ ITEM : "刊登"
    CAMPUS ||--o{ ITEM : "拾獲於"
    CATEGORY ||--o{ ITEM : "分類"
    ITEM ||--|| ITEM_SECRET : "擁有非公開驗證資訊"
    ITEM ||--o{ CLAIM : "被認領"
    USER ||--o{ CLAIM : "提出"
    CLAIM ||--|{ STATUS_LOG : "留下歷程"
    USER ||--o{ STATUS_LOG : "操作"
    CLAIM ||--o{ SUPPLEMENT : "補充資料"
    USER ||--o{ NOTIFICATION : "接收"
    CLAIM |o--o{ NOTIFICATION : "觸發"
    USER ||--o{ LOST_REPORT : "登記"
    CATEGORY ||--o{ LOST_REPORT : "分類"
    LOST_REPORT ||--o{ MATCH_RECORD : "配對到"
    ITEM ||--o{ MATCH_RECORD : "被推薦"

    USER {
        string user_id PK "使用者編號"
        string username UK "登入帳號"
        string password_hash "密碼雜湊（正式版）"
        string name "姓名"
        string role "student或admin"
        string affiliation "nkust、external或staff"
        string student_id "學號 校外人士可為空"
        datetime created_at "建立時間"
    }

    CAMPUS {
        string campus_id PK "校區編號"
        string campus_name UK "校區名稱"
    }

    CATEGORY {
        string category_id PK "類別編號"
        string category_name UK "類別名稱"
        string icon "圖示"
        boolean is_sensitive "是否為敏感類別"
    }

    ITEM {
        string item_id PK "物品編號"
        string name "物品名稱"
        string category_id FK "類別"
        string campus_id FK "拾獲校區"
        string finder_id FK "刊登人"
        string color "顏色"
        string location "大致地點"
        date found_date "拾獲日期"
        string public_desc "公開描述 50字內"
        string photo "壓縮後照片 可為空"
        boolean hidden "是否下架"
        datetime created_at "刊登時間"
    }

    ITEM_SECRET {
        string item_id PK, FK "物品編號 1對1"
        string marks "特殊標記"
        string contents "內部物品"
        string other "其他特徵"
        string finder_email "拾獲者Email 可為空"
    }

    CLAIM {
        string claim_id PK "申請編號"
        string item_id FK "被認領物品"
        string claimant_id FK "申請人"
        string applicant_name "申請時姓名"
        string student_id "申請時學號 可為空"
        string email "申請人Email"
        string contact "其他聯絡方式 可為空"
        string description "特徵描述 至少15字"
        string extra_info "其他證明 可為空"
        string status "申請狀態"
        string admin_note "管理員說明"
        boolean onsite_verified "是否已現場核對 設計新增"
        datetime created_at "申請時間"
        datetime updated_at "更新時間"
    }

    STATUS_LOG {
        string log_id PK "歷程編號"
        string claim_id FK "申請編號"
        string actor_id FK "操作者"
        string from_status "原狀態"
        string to_status "新狀態"
        string note "說明"
        datetime at "發生時間"
    }

    SUPPLEMENT {
        string supplement_id PK "補充編號"
        string claim_id FK "申請編號"
        string text "補充說明"
        datetime at "補充時間"
    }

    NOTIFICATION {
        string notification_id PK "通知編號"
        string user_id FK "接收者"
        string claim_id FK "相關申請 可為空"
        string item_id FK "相關物品 可為空"
        string type "通知類型"
        string title "標題"
        string body "內容"
        boolean is_read "是否已讀"
        datetime created_at "發送時間"
    }

    LOST_REPORT {
        string report_id PK "遺失登記編號"
        string owner_id FK "登記人"
        string name "物品名稱"
        string category_id FK "類別"
        string color "顏色"
        string campus "遺失校區 含不確定"
        date lost_date "遺失日期"
        string location "大致遺失地點"
        string description "描述 100字內"
        string status "open或closed"
        datetime created_at "登記時間"
        datetime closed_at "結案時間 可為空"
    }

    MATCH_RECORD {
        string report_id PK, FK "遺失登記"
        string item_id PK, FK "被推薦的物品"
        int score "符合度 0到100"
        datetime notified_at "通知時間"
    }
```

### 關係基數說明

| 關係 | 基數 | 說明 |
|---|---|---|
| USER — ITEM | 1 對 0..N | 一位使用者可刊登多件物品；一件物品只有一位刊登人 |
| CAMPUS — ITEM | 1 對 0..N | 一件物品只在一個校區拾獲 |
| CATEGORY — ITEM | 1 對 0..N | 一件物品屬於一個類別 |
| ITEM — ITEM_SECRET | 1 對 1 | 每件物品恰有一筆非公開驗證資訊（驗證特徵至少一項有值），以 `item_id` 同時作為主鍵與外來鍵 |
| ITEM — CLAIM — USER | N 對 M（以 CLAIM 拆解） | 一位使用者可認領多件物品，一件物品可被多位使用者申請，見下一節 |
| CLAIM — STATUS_LOG | 1 對 1..N | 申請建立時至少有一筆歷程（初始為待審核） |
| CLAIM — SUPPLEMENT | 1 對 0..N | 一筆申請可被要求補充多次 |
| USER — NOTIFICATION | 1 對 0..N | 通知一定屬於某位接收者 |
| CLAIM — NOTIFICATION | 0..1 對 0..N | 通知多半由申請觸發，也可能只與物品有關（例如物品被下架，或智慧配對推薦的物品） |
| USER — LOST_REPORT | 1 對 0..N | 一位使用者可有多筆遺失登記（進行中最多 5 筆） |
| LOST_REPORT — ITEM（以 MATCH_RECORD 拆解） | N 對 M | 一筆遺失登記可被推薦多件物品，一件物品可被推薦給多位失主，見下一節 |

---

## 二、組合實體（Associative Entity）

組合實體用來拆解兩個實體之間的多對多關係，並保存「關係本身」的屬性。本設計有以下 4 個：

### 1. CLAIM（認領申請）：拆解 USER 與 ITEM 的多對多

- **原本的關係**：一位使用者可以對多件物品提出認領，一件物品也可能同時被多位使用者申請，所以 USER 與 ITEM 是 N 對 M。
- **組合實體**：CLAIM 以外來鍵 `claimant_id`（指向 USER）與 `item_id`（指向 ITEM）連結兩邊。
- **關係本身的屬性**：申請描述、Email、聯絡方式、申請狀態、管理員說明、現場核對結果與申請時間，這些屬性不屬於使用者，也不屬於物品，只屬於「這位使用者對這件物品的這次申請」。
- **鍵的設計**：以 `claim_id` 作為代理主鍵。另加商業規則：**同一使用者對同一物品同時只能有一筆進行中的申請**（狀態為待審核、需要補充資料、審核通過），可用 `(claimant_id, item_id)` 的部分唯一索引或應用程式檢查實現，這就是 `checkClaimEligibility` 檢查「重複申請」的依據。被拒絕後可重新申請，所以不能直接用 `(claimant_id, item_id)` 當唯一主鍵。

### 2. STATUS_LOG（狀態歷程）：拆解 CLAIM 與 USER（操作者）的多對多

- **原本的關係**：一筆申請會被多位使用者操作（申請人補充、管理員審核與完成領取），一位使用者也會操作多筆申請，所以 CLAIM 與 USER（操作者）是 N 對 M。
- **組合實體**：STATUS_LOG 以 `claim_id` 與 `actor_id` 連結兩邊。
- **關係本身的屬性**：原狀態（`from_status`）、新狀態（`to_status`）、說明（`note`）與發生時間（`at`），也就是「誰在什麼時候把這筆申請從什麼狀態改成什麼狀態」。
- **用途**：支援 hw3 的「處理歷程」顯示與稽核；對應 hw4 的 `StatusLog`。

### 3. NOTIFICATION（站內通知）：拆解 USER 與 CLAIM 的多對多

- **原本的關係**：一位使用者會因為多筆申請收到通知，一筆申請的狀態改變會通知多位使用者（例如完成領取時，同物品其他進行中申請的申請人也會被通知），所以 USER 與 CLAIM 是 N 對 M。
- **組合實體**：NOTIFICATION 以 `user_id` 與 `claim_id`（可為空）連結兩邊。
- **關係本身的屬性**：通知類型、標題、內容、是否已讀與發送時間。
- **用途**：支援 FR-10 與 UC-07 的未讀數量與已讀標示；對應 hw4 的 `Notification`。

### 4. MATCH_RECORD（配對紀錄）：拆解 LOST_REPORT 與 ITEM 的多對多

- **原本的關係**：一筆遺失登記可能對應多件相似的拾獲物品，一件拾獲物品也可能同時符合多位失主的登記，所以 LOST_REPORT 與 ITEM 是 N 對 M。
- **組合實體**：MATCH_RECORD 以 `report_id`（指向 LOST_REPORT）與 `item_id`（指向 ITEM）組成複合主鍵。
- **關係本身的屬性**：符合度 `score` 與通知時間 `notified_at`。複合主鍵同時保證**同一組配對只會通知一次**。
- **刻意不儲存「配對原因」**：原因由評分函式依當下的公開資料即時計算，物品狀態改變後推薦會跟著更新，不會留下過期的原因。
- **隱私**：配對只使用 ITEM 的公開欄位，**不讀取 ITEM_SECRET**；MATCH_RECORD 與 LOST_REPORT 只有登記人與管理員可讀。
- **用途**：支援 FR-12 與 UC-11；對應 hw4 的 `MatchResult`。

> 補充：ITEM_SECRET 是 ITEM 的 1 對 1 **垂直拆分**（為隔離敏感資料而獨立成表），不是組合實體。

---

## 三、資料字典

### USER（使用者）

| 欄位 | 資料型態 | 鍵 | 必填 | 說明與限制 |
|---|---|---|---|---|
| user_id | String | PK | ✔ | 使用者編號 |
| username | String | UK | ✔ | 登入帳號，不可重複 |
| password_hash | String |  | ✔ | 密碼雜湊；原型使用示範帳號（密碼明文寫在程式中），正式版必須雜湊儲存 |
| name | String |  | ✔ | 姓名 |
| role | Enum |  | ✔ | `student` 或 `admin`；校外人士也是 `student` 角色，權限相同 |
| affiliation | Enum |  | ✔ | `nkust`（高科大師生）、`external`（校外人士）或 `staff`（管理員） |
| student_id | String |  | 條件 | 高科大師生填寫，校外人士與管理員為空 |
| created_at | DateTime |  | ✔ | 建立時間 |

對應 hw4：`User`、`Student`、`Admin` 以單一資料表加 `role` 欄位實作（單表繼承）。

### CAMPUS（校區）

| 欄位 | 資料型態 | 鍵 | 必填 | 說明與限制 |
|---|---|---|---|---|
| campus_id | String | PK | ✔ | 校區編號 |
| campus_name | String | UK | ✔ | 建工、燕巢、第一、楠梓、旗津（共 5 筆） |

### CATEGORY（物品類別）

| 欄位 | 資料型態 | 鍵 | 必填 | 說明與限制 |
|---|---|---|---|---|
| category_id | String | PK | ✔ | 類別編號 |
| category_name | String | UK | ✔ | 3C 產品、錢包、證件、衣物及配件、書籍及文具、鑰匙、其他（共 7 筆） |
| icon | String |  | 否 | 無照片時顯示的圖示 |
| is_sensitive | Boolean |  | ✔ | 證件、錢包、3C 產品為 true，刊登時顯示敏感照片警告 |

### ITEM（拾獲物品，僅含公開資訊）

| 欄位 | 資料型態 | 鍵 | 必填 | 說明與限制 |
|---|---|---|---|---|
| item_id | String | PK | ✔ | 物品編號 |
| name | String(20) |  | ✔ | 物品名稱，不含個資 |
| category_id | String | FK → CATEGORY | ✔ | 類別 |
| campus_id | String | FK → CAMPUS | ✔ | 拾獲校區（限高科大 5 校區） |
| finder_id | String | FK → USER | ✔ | 刊登人 |
| color | String |  | ✔ | 顏色，12 種選項之一 |
| location | String(30) |  | ✔ | 大致地點，不含個資 |
| found_date | Date |  | ✔ | 拾獲日期，不可為未來 |
| public_desc | String(50) |  | ✔ | 公開描述，50 字內，不含個資 |
| photo | String |  | 否 | 壓縮後（最長邊 800px、500KB 內）的圖片 |
| hidden | Boolean |  | ✔ | 是否下架，預設 false |
| created_at | DateTime |  | ✔ | 刊登時間 |

> 「公開狀態」（待認領、認領處理中、已領回）**不存欄位**，由 `derivePublicStatus` 依該物品的 CLAIM 狀態推算，避免與申請狀態不一致。

### ITEM_SECRET（非公開驗證資訊）

| 欄位 | 資料型態 | 鍵 | 必填 | 說明與限制 |
|---|---|---|---|---|
| item_id | String | PK、FK → ITEM | ✔ | 與物品 1 對 1 |
| marks | String(200) |  | 三擇一 | 特殊標記 |
| contents | String(200) |  | 三擇一 | 內部物品 |
| other | String(200) |  | 三擇一 | 其他特徵 |
| finder_email | String(100) |  | 否 | 拾獲者 Email，方便管理員聯絡交接；有填時須為 Email 格式 |

存取限制：只有管理員（`role = admin`）可讀取；公開頁面、搜尋與通知不得查詢本表。

### CLAIM（認領申請，組合實體）

| 欄位 | 資料型態 | 鍵 | 必填 | 說明與限制 |
|---|---|---|---|---|
| claim_id | String | PK | ✔ | 申請編號 |
| item_id | String | FK → ITEM | ✔ | 被認領的物品 |
| claimant_id | String | FK → USER | ✔ | 申請人，不可是物品刊登人 |
| applicant_name | String(20) |  | ✔ | 申請時填寫的姓名 |
| student_id | String |  | 條件 | 申請時填寫的學號，校外人士為空 |
| email | String(100) |  | ✔ | 申請人 Email，僅管理員可見 |
| contact | String(50) |  | 否 | 其他聯絡方式（例如 LINE ID） |
| description | String(500) |  | ✔ | 特徵描述，15～500 字 |
| extra_info | String(500) |  | 否 | 其他證明 |
| status | Enum |  | ✔ | `PENDING`、`NEED_INFO`、`APPROVED`、`REJECTED`、`COMPLETED` |
| admin_note | String(300) |  | 否 | 管理員最近一次的說明或理由 |
| onsite_verified | Boolean |  | ✔ | 是否已現場核對，預設 false；完成領取時必須為 true。**設計新增，原型尚未儲存**（見下方對應表） |
| created_at | DateTime |  | ✔ | 申請時間 |
| updated_at | DateTime |  | ✔ | 最後更新時間 |

### STATUS_LOG（狀態歷程，組合實體）

| 欄位 | 資料型態 | 鍵 | 必填 | 說明與限制 |
|---|---|---|---|---|
| log_id | String | PK | ✔ | 歷程編號 |
| claim_id | String | FK → CLAIM | ✔ | 所屬申請 |
| actor_id | String | FK → USER | ✔ | 操作者（申請人或管理員） |
| from_status | Enum |  | 否 | 原狀態；建立申請時為空 |
| to_status | Enum |  | ✔ | 新狀態 |
| note | String(300) |  | 否 | 說明；拒絕與要求補充時必填 |
| at | DateTime |  | ✔ | 發生時間 |

### SUPPLEMENT（補充資料）

| 欄位 | 資料型態 | 鍵 | 必填 | 說明與限制 |
|---|---|---|---|---|
| supplement_id | String | PK | ✔ | 補充編號 |
| claim_id | String | FK → CLAIM | ✔ | 所屬申請，申請狀態須為 `NEED_INFO` 才可新增 |
| text | String(500) |  | ✔ | 補充說明，5～500 字 |
| at | DateTime |  | ✔ | 補充時間 |

### NOTIFICATION（站內通知，組合實體）

| 欄位 | 資料型態 | 鍵 | 必填 | 說明與限制 |
|---|---|---|---|---|
| notification_id | String | PK | ✔ | 通知編號 |
| user_id | String | FK → USER | ✔ | 接收者 |
| claim_id | String | FK → CLAIM | 否 | 觸發的申請 |
| item_id | String | FK → ITEM | 否 | 相關物品 |
| type | Enum |  | ✔ | `SUBMITTED`、`NEED_INFO`、`APPROVED`、`REJECTED`、`COMPLETED`、`MATCH`（智慧配對） |
| title | String |  | ✔ | 標題 |
| body | String |  | ✔ | 內容，不含 Email 與驗證特徵 |
| is_read | Boolean |  | ✔ | 預設 false |
| created_at | DateTime |  | ✔ | 發送時間 |

---

### LOST_REPORT（遺失登記）

| 欄位 | 資料型態 | 鍵 | 必填 | 說明與限制 |
|---|---|---|---|---|
| report_id | String | PK | ✔ | 遺失登記編號 |
| owner_id | String | FK → USER | ✔ | 登記人，管理員帳號不可登記 |
| name | String(20) |  | ✔ | 物品名稱，不含個資 |
| category_id | String | FK → CATEGORY | ✔ | 類別 |
| color | String |  | ✔ | 顏色，12 種選項之一 |
| campus | String |  | ✔ | 遺失校區：高科大 5 校區之一或「不確定」 |
| lost_date | Date |  | ✔ | 遺失日期，不可為未來 |
| location | String(30) |  | ✔ | 大致遺失地點，不含個資 |
| description | String(100) |  | ✔ | 描述，不含個資；用於關鍵字配對 |
| status | Enum |  | ✔ | `open`（進行中）或 `closed`（已結案）；每位使用者進行中最多 5 筆 |
| created_at | DateTime |  | ✔ | 登記時間 |
| closed_at | DateTime |  | 否 | 結案時間 |

存取限制：只有登記人與管理員可讀，不出現在公開頁面與搜尋；內容含個資偵測。

### MATCH_RECORD（配對紀錄，組合實體）

| 欄位 | 資料型態 | 鍵 | 必填 | 說明與限制 |
|---|---|---|---|---|
| report_id | String | PK、FK → LOST_REPORT | ✔ | 遺失登記 |
| item_id | String | PK、FK → ITEM | ✔ | 被推薦的物品 |
| score | Integer |  | ✔ | 符合度 0～100，通知門檻為 50 |
| notified_at | DateTime |  | ✔ | 通知時間；複合主鍵確保同一組配對只通知一次 |

## 四、與 hw4 類別圖及原型儲存的對應

| ERD 實體 | hw4 類別 | 原型儲存 | 差異說明 |
|---|---|---|---|
| USER | `User`、`Student`、`Admin` | `DEMO_USERS` 常數（`js/data.js`）；登入狀態存 `lf_session` | 單表繼承，以 `role` 區分；原型的帳號不存在 localStorage |
| CAMPUS | 類別圖未獨立建模（`Item.campus` 為字串） | `CAMPUSES` 常數 | 正規化後獨立成表，避免校區名稱拼寫不一致 |
| CATEGORY | `Category` | `CATEGORIES`、`SENSITIVE_CATEGORIES` 常數 | 新增 `is_sensitive` 欄位，對應敏感類別警告 |
| ITEM | `Item` | `lf_items` | 欄位一致；`category`、`campus`、`finderId` 在 ERD 改為外來鍵 |
| ITEM_SECRET | `ItemSecret` | `lf_secrets`（以物品編號為鍵） | 一致，與公開資料分開存放；含 `finderEmail` |
| CLAIM | `Claim` | `lf_claims` | `history`、`supplements` 在原型內嵌為陣列，ERD 拆成獨立資料表；**ERD 的 `onsite_verified` 原型尚未儲存**（完成領取時只檢查勾選，不留紀錄）；原型不另存申請人身分別，由 `claimant_id` 對應的 USER 推得 |
| STATUS_LOG | `StatusLog` | `lf_claims` 內的 `history` 陣列 | 正規化為獨立資料表 |
| SUPPLEMENT | `Supplement` | `lf_claims` 內的 `supplements` 陣列 | 正規化為獨立資料表 |
| NOTIFICATION | `Notification` | `lf_notifications` | 一致 |

| LOST_REPORT | `LostReport` | `lf_lost` | 欄位一致；原型的 `ownerId` 對應 `owner_id` |
| MATCH_RECORD | `MatchResult`（推薦結果為即時計算的值物件） | `lf_matches`（`lostId`、`itemId`、`score`、`notifiedAt`） | 只儲存「已通知過」的組合，用來避免重複通知；分數與原因以即時計算為準 |

> 實作時請以實際的 `js/storage.js`、`js/items.js`、`js/claims.js`、`js/lost.js`、`js/matching.js` 欄位為準，若程式欄位名稱與本文件不同，請同步修正其中一邊。

---

## 五、設計重點與正規化檢查

1. **公開與非公開資料分表**：`ITEM` 與 `ITEM_SECRET` 分開，公開查詢只碰 `ITEM`，符合 NFR-01，也是防冒領的核心設計。
2. **第一正規化（1NF）**：歷程與補充資料原本是 `Claim` 內的陣列（重複群組），已拆成 `STATUS_LOG` 與 `SUPPLEMENT`，每個欄位只存單一值。
3. **第二正規化（2NF）**：所有資料表皆使用單一欄位代理主鍵，非鍵欄位不會只依賴部分主鍵。
4. **第三正規化（3NF）**：校區、類別獨立成表，避免「校區名稱」「類別圖示」等非鍵欄位依賴其他非鍵欄位。
5. **推導資料不儲存**：物品公開狀態、申請人身分別、未讀通知數量、各狀態申請筆數皆由查詢計算，避免資料不一致。
6. **刻意保留的重複**：`CLAIM` 保存申請當時的姓名、學號（`applicant_name`、`student_id`），是為了保留申請當下的紀錄，使用者日後修改個人資料時，不影響已送出的申請與列印的領取確認單。
7. **存取控制**：`ITEM_SECRET` 僅管理員可讀；`CLAIM`、`NOTIFICATION` 只有本人與管理員可讀；原型的 `localStorage` 無法真正強制這些限制（見 NFR-06），正式版需由伺服器端驗證。
8. **個資最少蒐集**：Email 只存在 `CLAIM.email` 與 `ITEM_SECRET.finder_email`，不進公開資料表，也不寫入通知內容。
9. **配對只看公開欄位**：智慧配對只讀 `ITEM` 的公開欄位與 `LOST_REPORT`，不讀 `ITEM_SECRET`，避免配對分數變成猜驗證特徵的工具。
