# いつ、どのモデルを使うか

seien が使うモデルは 2 種類です。どちらも設定で宛先を変えられます。

- **文を書くモデル:** アバターの言葉を書く。既定は Claude。Anthropic の Messages API (`/v1/messages`) を持つサーバなら、自分のものにも替えられる
- **決定モデル:** 決まった選択肢から 1 つ選ぶ。既定は Jev。`/v1/systemone` を持つサーバなら、自分のものにも替えられる

モデルの呼び方を変えるときは、この図も同じ PR で直してください。もとのコードは `src/main/coach-controller.ts` です。

## 全体の流れ

```mermaid
flowchart TD
  subgraph triggers[きっかけ]
    timer["時計<br>起動の 15 秒後と、設定の間隔ごと (既定 60 分)"]
    manual["メニューの Ask for a task now<br>kaneo をつないだとき"]
    talk["アバターをクリックして話しかける"]
    answer["「やった」「あとで」を押す"]
  end

  timer --> pick
  manual --> pick
  pick["コード: kaneo を読み、優先度と期限の順で 1 件選ぶ<br>「あとで」のタスクは 2 時間とばす"]
  pick -->|ある| ask(["文を書くモデル<br>頼む文"])
  pick -->|"無い・読めない<br>(時計のとき)"| silent["何も言わない"]
  pick -->|"無い・読めない<br>(時計以外)"| fixed["決まった文"]

  talk --> reply(["文を書くモデル<br>返事と、覚えること・忘れること"])
  answer --> record["コード: kaneo に記録する"] --> fixed

  ask --> bubble["吹き出しに出す"]
  reply --> bubble
  fixed --> bubble
  bubble --> who{"表情と動作は<br>誰が選ぶ?"}
  who -->|"既定"| decider(["決定モデル"])
  who -->|"設定で切り替えたとき"| self(["文を書くモデル"])
  decider --> perform["アバターの表情と動作、吹き出しの色"]
  self --> perform

  classDef writer fill:#ffeed3,stroke:#b54e14,color:#3a3145
  classDef chooser fill:#dcecff,stroke:#2c69ad,color:#3a3145
  class ask,reply,self writer
  class decider chooser
```

丸い枠がモデルの呼び出しで、橙が文を書くモデル、青が決定モデルです。1 分ごとの確認は時計を見るだけで、モデルも kaneo も呼びません。会話の吹き出しが開いている間は、最後の言葉から 10 分たつまで、時計は声をかけません。

## 呼び出しごとの中身

| いつ                        | モデル         | 渡すもの                                                                                                     | 待つ時間                                             | 使えないとき         |
| --------------------------- | -------------- | ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------- | -------------------- |
| タスクを頼む                | 文を書くモデル | タスクの題、説明 (1000 字まで)、優先度、期限、覚えていること、Instructions、時刻                             | Claude 60 秒、自分のサーバ 5 分                      | 決まった文           |
| 話しかけられた              | 文を書くモデル | 言われたこと、直前の 10 往復、覚えていること、Instructions、時刻、未完了のタスク 30 件までの題と優先度と期限 | 同上。何かを覚えるか忘れるときは、続けてもう一度呼ぶ | 理由を吹き出しで言う |
| 吹き出しを出したあと        | 決定モデル     | できごとの種類、アバターの言葉、タスクの題と優先度と期限                                                     | 5 秒                                                 | 決まった表情と動作   |
| 同上 (設定で切り替えたとき) | 文を書くモデル | 同上                                                                                                         | Claude 10 秒、自分のサーバ 30 秒                     | 決まった表情と動作   |

- タスクを頼むときに表情と動作を選ぶモデルへ渡すのは、モデルが書いた文ではなく決まった文です。書いた文には、タスクの説明の中身が混ざることがあるためです。
- 会話では、モデルの返事をそのまま渡します。本人が打った言葉は渡しません。
- 話しかける入力欄を開いただけのときは、どのモデルも呼びません。

## 宛先と鍵

```mermaid
flowchart LR
  writer(["文を書くモデル"]) --> w1{"設定の Address"}
  w1 -->|"既定"| claude["Claude<br>鍵が要る"]
  w1 -->|"変えた"| own["自分のサーバ (Ollama など)<br>鍵は無くてもよい"]
  chooser(["決定モデル"]) --> d1{"設定の Address"}
  d1 -->|"既定"| jev["Jev<br>鍵が要る"]
  d1 -->|"変えた"| compat["/v1/systemone を持つ自分のサーバ<br>鍵は無くてもよい"]

  classDef w fill:#ffeed3,stroke:#b54e14,color:#3a3145
  classDef c fill:#dcecff,stroke:#2c69ad,color:#3a3145
  class writer w
  class chooser c
```

`http://` が使えるのは、自分のネットワークの中の宛先だけです。

## まだ無いもの (案)

ここは決まっていない案で、コードにはありません。点線は、まだ無いつながりです。

```mermaid
flowchart LR
  tick["1 分ごとの確認"] -.-> judge(["決定モデル<br>今、声をかけるべきか #36"])
  away["離席と操作の有無 #38"] -.-> judge
  app["使っているアプリ名 #39"] -.-> judge
  calendar["カレンダー #40"] -.-> judge
  history["反応の履歴 #41"] -.-> judge
  shot["画面のスクリーンショット #37"] -.-> judge
  shot -.-> reply(["文を書くモデル<br>会話"])
  judge -.->|かける| ask(["文を書くモデル<br>頼む文"])
  judge -.->|待つ| wait["何も言わない"]

  classDef w fill:#ffeed3,stroke:#b54e14,color:#3a3145,stroke-dasharray:4
  classDef c fill:#dcecff,stroke:#2c69ad,color:#3a3145,stroke-dasharray:4
  class ask,reply w
  class judge c
```
