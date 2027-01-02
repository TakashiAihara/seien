# seien

A desktop avatar that asks you to do your tasks and cheers you on

## Usage

You can also ask the avatar how seien works: with a model that can use tools, it looks the answer up here and
knows which settings are on.

### Start and look

- Start seien, then choose `Choose avatar (.vrm)…` from the tray menu.
- Drag the avatar to move it; the window is click-through outside the avatar.
- It glances at a cursor that moves near it, and every few minutes also at one far across the
  screen. It likes it when you pet its head: move the cursor back and forth over it without a button. The
  settings switch both off.
- It does not always stand the same way: after each thing it says it takes a stance that fits.
- It also moves when nothing happens: it shifts, looks around or tilts its head about twice a minute, and
  every few minutes it stretches, yawns, lets a leg dangle or dances a little. In the morning it stretches
  more, and late in the evening it yawns and nods off. It keeps calmer after a hard talk, after the diary and
  while you work together, and still while something fills the screen, while you are in a call or away, and
  while it rests. `Move by itself` in the settings makes this less, more, or none.
- Resize the avatar from `Avatar size` in the menu, or by turning the wheel on it while you hold Ctrl.
- Drag the speech bubble to where you want it next to the avatar; `Reset bubble position` in the menu
  puts it back above the head.
- Right-click the avatar for the same menu as the tray icon.
  `Talk` opens the field to type in, `Open diary folder` shows the diaries, and `Quit` ends seien.

### Tasks and asks

- seien keeps a list of tasks itself, so you need no other tool. Tell the avatar what you have to do
  ("the invoice, by Friday"), or open `Tasks…` in the menu to add, change, finish or delete tasks.
  While there is no task, it asks once a day what you are going to do. The list stays in
  `tasks.json` in the app's data folder; finished tasks can be reopened for 30 days.
- In the morning it asks once what the day is for, instead of its first ask: pick up to three tasks, type
  something new, or leave it to seien. It asks for those first, and when they are done, whether you want to go
  on or call it a day. It skips the question when you asked it in the evening to come back to a task.
  `Pick tasks for today…` in the menu does it at any time, and the settings switch it off.
- With your Google calendar connected, the morning starts with your day: what is on and when, and where you
  have time, before it asks what you want to do. It says so once, before noon, also on a day without tasks.
- To also be asked for the tasks of a [kaneo](https://kaneo.app) project, enter its address, the
  project ID and an API key in `Settings…`.
- seien asks you for one open task at a time in a speech bubble, most urgent first, and records your
  answer where the task came from:
  - `Done` (やった) finishes the task. In kaneo it moves to the project's finished column and gets a
    comment.
  - `Start` (始める) lets the avatar work along: it stays quiet for 25 minutes, which you can change in
    the settings, and then asks once how it is going.
  - `Too much` (小さくして) asks for one tiny first step instead, and for a smaller one if that is still
    too much. The task stays open until you say it is done.
  - `Later` (あとで) puts the task off and lets you choose until when: in an hour, today, or in the
    morning. At that time seien asks for it first, once you are there. Without a choice it is two hours.
    kaneo gets a comment with the time.
- It asks again on the interval you set (60 minutes by default), or now with `Ask for a task now`. Choose in
  the settings whether it asks gently (half as often, at most 4 times a day), normally or persistently (twice
  as often). That changes how often, never how it speaks to you. While you are getting things done, it steps
  back by itself.
  With a decision model, the model looks at the moment once a minute and may ask sooner, or wait for
  up to twice that long. It is told the task, how long you have been at the computer, and when you
  answered before. Switch this off in the settings.
- seien never does a task by itself: it keeps and reads tasks, asks you, and records your answer. It
  uses a tool only while you talk to it, to collect your tasks, or to mark one as finished.

### When it stays quiet

- `Be quiet for 1 hour` and `Take today off` in the menu send it to sleep: it closes its eyes and says
  nothing by itself, but you can still click it and talk. `Come back` wakes it. A day ends at 5 in the
  morning. Quiet hours for every day are in the settings. What comes due meanwhile waits, and seien does not
  hand it to you all at once afterwards.
- On Windows it also stays quiet while something fills the screen, such as a game or a presentation, and
  during calls: while a program uses the microphone or the camera, and five minutes longer. It reads that from
  Windows, never what is said. Name programs that use the microphone for something else in the settings.
  If you allow it in the settings, the decision model is told the name of the app you are using.
- Ten minutes before an appointment in your Google calendar, seien says so once: "'Dentist' in 10 minutes." If
  you come back to the computer later, it says so then, but not once it has begun. It stays silent in a call,
  while something fills the screen, in your quiet hours and while you rest. An open question makes way for it;
  click the avatar to get it back.
- Connect your Google calendar, and seien also stays quiet from ten minutes before an appointment until it
  ends. All-day entries, those marked as free and declined invitations do not count; tentative ones and
  invitations you have not answered do. Use `Ask for a task now` at any time. See Google calendar below.
- It stays quiet while you are away: no key or mouse for 5 minutes, or a locked screen. It never
  learns what you type. When it asked and how you answered stays in `history.json` in the settings
  folder for 60 days, without the task; clear it in the settings.

### Talking

- Click the avatar to talk to it; press Enter to send and Escape to close. This needs an Anthropic API
  key. It remembers what you said until you quit, and knows the titles, priorities and due dates of
  your open tasks.
- `Name` in the settings, under Avatar, is what the avatar calls itself. It counts for more than a name in the
  instructions; the app is still called seien.
- `Instructions` in the settings tell the model how the avatar should talk and behave: its tone, its name,
  what to call you. They apply to what the model writes, not to the fixed lines or the motions.
- When you speak of wanting to die or of hurting yourself, seien leaves the diary and the tasks, says that it
  is worried, and shows whom you can reach right now. This works without a model too. It remembers nothing of
  it and does not ask for tasks until the next day. The activity log still holds what was said. seien is no
  replacement for people who can help.

### Models

- With an Anthropic API key, Claude writes what the avatar says. Without one, it uses a fixed line.
- Instead of Claude, a model on your own computer or network can write what the avatar says: any server
  with the Anthropic Messages API (`/v1/messages`), such as [Ollama](https://ollama.com), or any
  service or server with the OpenAI-compatible API (`/v1/chat/completions`). Enter its
  address and the model's name in the settings; it needs no key. The same model can also pick the
  expressions and motions, so that nothing leaves your network except for kaneo.
- With a decision model (any server with the `/v1/systemone` API, such as TypeSafe's Jev), the
  model picks the avatar's expression for each moment, and what its arms, head and body do. Without one, fixed ones are used.

### Memory

- The avatar has a memory that grows by itself, in two Markdown files in the `memory` folder of the app's
  data folder: `USER.md` is about you, and `SEIEN.md` is what it learned about how to talk to you and
  how to ask. They go to the model with every line it writes, and what it says goes on to the decision
  model.
  - It adds to them while you talk. Ten minutes after a talk, or after ten answers to its asks, and at
    most once an hour, the model also goes over what is new by itself. It may only write down what your
    own words or at least five answers bear out, and never uses what is on your screen, what a tool
    returned, or the titles of tasks from other programs.
  - Each file has a limit, 3000 and 2000 characters. When one is full, the model has to merge or remove
    notes before it can add one; nothing drops out by age.
  - Read and change them under `Memory…` in the menu or in any editor. seien only changes lines that
    start with a hyphen. Switch all of it off in the settings.
  - `Memory…` also lists what changed, when, and on which words it rests, for the last 500 changes. Edit
    or forget a note there, or take a change back. The list is `journal.jsonl` in the same folder.
  - It also writes down how a kind of work gets done with you, one Markdown file each in `memory/ways`, in
    the form of a skill. It does so from what you say or from at least three small steps you did, and
    reads them when you ask for a smaller step and while you talk. It leaves the ones you change alone.
    One that was not used for 90 days rests: it stays in the folder, but the model no longer hears of it.
  - What you and the avatar said is kept for a year in `memory/talks`, apart from answers about your
    screen. When you refer to something from an earlier talk, the model looks for it there by words and
    days. `Memory…` deletes all of it at once.

### Diary

- In the evening it writes your diary with you. Once a day from 21:00, while you are there and nothing fills
  the screen, it offers to look back at the day; `Diary…` in the menu starts at any time.
  - It names what it saw you finish and asks what else you did, and what is not finished or on your mind.
    With a model it answers you and sorts what you say; without one, your words go in as they are. You read
    the text, correct it, and only then keep it. When you stop midway or say nothing for 30 minutes, what you
    said so far is kept.
  - While you write, it asks nothing about your tasks. A wish or a worry is only written down. It never counts,
    blames, or writes down what you did not say.
  - After you keep the diary, a task on your list that you called done is marked as done, and the avatar says
    so. Tasks from other tools stay as they are. When you said that a task on the list is not finished, it asks
    once: "Shall I ask you about it again tomorrow?" With yes, the next morning starts with that task. With no,
    it does not come up the next day, and it stays on the list. With a model, you can also ask it to put
    something on the list.
  - Each day is one Markdown file, in the `diary` folder of the app's data folder or a folder you choose, such
    as an Obsidian vault. A file that is there already is kept, and the diary goes below. Diaries are never
    deleted.
  - It remembers days that were hard and things you got through, each with its date, in `DAYS.md` next to
    the memory. It uses them to find the right tone and speaks of one only when you do. Asks and cheers by
    itself get them at most once a day, and after 60 days a day is no longer on its mind. Tell it that
    something is behind you, or change the notes under `Memory…`. It can also look up what you said for a
    diary you kept. Switch this off in the settings. What you say goes to the model that writes for the
    avatar either way.

### Looking at your screen

- On Windows you can let the avatar look at the window you are using, in the apps you name. It then
  cheers you on about what you are doing, finds a better way into the task it asks for, and answers when
  you ask about your screen. The bubble says when it looked. The picture goes to the model that writes
  what the avatar says; it is never saved, not even in the log. This is off until you switch it on.

### Extensions

- `Extensions…` in the menu connects [MCP](https://modelcontextprotocol.io) servers, which give the
  avatar tools to use while you talk to it, such as looking something up or writing it down. Paste the
  `mcpServers` JSON from the server's instructions: a `command` that seien starts on your computer, or
  a `url`. Servers that need a sign-in in the browser do not work yet.
  - The avatar asks in its bubble before it uses a tool, once or from then on. Tools that, by their
    server's word, only read run without a question. Change this for each tool in the same window.
  - What a tool returns goes to the model that writes what the avatar says, not to the decision model.
  - To be asked for tasks that live in one of these programs, say in the same window where they are, in
    your own words. The model collects them about once an hour, using only tools that read, and marks a
    task as finished there when you press `Done`. This needs a model that can use tools, and costs a
    few of its calls each time.
  - A plugin is a folder that brings servers and skills, in the form
    [Claude Code](https://code.claude.com/docs/en/plugins) uses. Put it in the plugins folder, which
    the window opens, and turn it on there. seien uses its MCP servers and its skills, which are
    instructions the model reads when they fit; hooks, commands and agents are ignored.
  - The servers and their keys are saved in `extensions.json` in the app's data folder, encrypted where
    the system allows it. A program you add runs with your rights, so add only ones you trust.

### Google calendar

seien works without Google. To let it go by your calendar, connect it once, under Google in the settings:

1. `Open Google's page…` opens Google's setup for personal use. Sign in, agree to Google's terms, press
   Continue, and then Download JSON. Google shows the secret in this file only once. It makes a key that works
   for your account alone, so there is no review by Google and no warning about an unverified app.
2. `Choose the downloaded file…` reads that file and opens your browser, where you allow seien to see your
   calendars. After that you can delete the file.

- seien asks Google every ten minutes, while you are at the computer, for the appointments of the next day:
  when they are, what they are called, whether they count as free, and whether you accepted. It does not ask
  for places, descriptions or other people, and it cannot change anything.
- The titles are for you alone. seien shows them in the bubble as they are, without web addresses, and keeps
  them out of its log, its memory and every model. Ask the avatar about your day, and it knows the times only;
  `Pick tasks for today…` in the menu shows the titles again. With `Tell me in the morning what is on today`
  and `Tell me ten minutes before an appointment starts` both off, seien does not even ask Google for them.
- Only your own calendar counts at first. Tick others under `Calendars that count` and save.
- The decision model is told how many minutes are left until the next appointment, and the model that writes
  when the appointments of the day are. Neither gets anything else from your calendar.
- The file and the access are saved in `google.json` in the app's data folder, encrypted where the system
  allows it. `Disconnect` gives the access back to Google; `Connect again…` needs no new file.
- When Google takes the access back, the avatar says so once. At work, your organization may not allow the
  connection.
- Google's page for personal use works for one account. A file of the type Desktop app from another Google
  Cloud project works too, but while that project is in testing, Google ends the access after seven days.

### Gmail

Once Google is connected, seien can also tell you of a mail that seems to wait for your answer, and ask whether to
stop a newsletter that you never open. This is off until you press `Let seien see who writes to me…` under Google in
the settings and tick both boxes at Google. It needs no new file.

- seien sees who wrote to whom, when, the subject, whether you opened it, and what the mail says about its sender. It
  asks Google for the narrowest access there is, with which Google does not hand out what a mail says, nor its
  attachments. It cannot write, send, move or delete anything in your mailbox.
- A mail seems to wait when it is addressed to you, comes from somebody you have written to before, and is still
  the last one of its thread in your inbox four hours later. After seven days it no longer counts. Newsletters,
  lists and mail from programs never do. To tell a question from a mere thank-you, seien would have to read the mail,
  so it may bring up the latter too; and it does not bring up people who write to you for the first time.
- `Open it` shows the mail in your browser, `Later` brings it back after three hours, and `No answer needed` ends it.
  Without an answer it comes back once.
- A newsletter counts as never opened when at least four issues from its sender lie in your inbox, over ten days or
  more, and you opened and starred none of them. seien asks about one a day at most. `Stop it` sends the sender the one
  request that the mail itself offers for this. Where the sender wants you to confirm on a page, the button opens that page
  in your browser instead, and where only a mail helps, it opens Gmail, which has a button for that. `Keep it` ends the
  question, and `Later` brings it back after a week. Nothing is stopped before you press.
- When Gmail could not confirm that a newsletter comes from where it says, seien does not touch it, because any answer
  would only tell its sender that you are there.
- Turn on `Go over all new mail for me, and learn what I do not need`, and the decision model goes over every new mail
  instead, like a secretary would. It is off at first, because the model then gets to know who wrote each new mail, its
  subject, and how you dealt with that sender before. Without an address of your own for the decision model, that is
  TypeSafe's server. It needs a decision model; until one answers, the rule above holds.
  - What seems urgent, seien tells you at once. The rest waits until you are between two things: back at the computer, or
    done with a task, a call or an appointment. Then it names up to three that are worth a look, at most every two hours
    and five times a day. After four hours it no longer waits for a break.
  - It learns from what you open, what you leave unopened, and `I don't need this kind`. It keeps a mail from you only when
    the model is sure and you gave it a reason: you said so, or you left three or more of that sender unopened and opened
    none. It never does that with people you have written to. When in doubt it tells you, or asks once whether you
    still need the mail of a sender.
  - `Mail…` in the menu shows what it kept from you, what waits for a break and what was urgent. `Bring back` there
    counts too, and so does `Not needed`.
  - Saved are counts only, next to Google's ids and a fingerprint of each sender, in `mail-sort.json`.
- Apart from that, seien brings up one of these at a time, at most one an hour and three a day, and only when it may speak at all.
- Names and subjects are for you alone. seien shows them in the bubble, without web addresses, and keeps them out of
  its log, its memory and every model, except for the decision model once you turn that on. They are not saved either: `mail.json` in the app's data folder holds only
  Google's ids of the mails you were told of, and a fingerprint of the senders of newsletters you were asked about.
- It looks every ten minutes while you are at the computer, at the newest 500 mails of your inbox and the newest 300 you
  sent. Turn `Tell me of a mail that seems to wait for my answer` and `Ask me whether to stop a newsletter I never open`
  off, leave the third one off, and it does not look at all.

### Keys and the log

- Keys are stored in `secrets.json` in seien's settings folder, encrypted with the system's
  keychain where available, and never in `settings.json`.
- Addresses must start with `https://`, except on your own network, where `http://` works too. A saved
  key stays with its server: it is not sent to a new address.
- Everything seien does is recorded in full, one file per day, in a folder that `Open log folder` in
  the tray menu opens: what set an ask off, the tasks it chose from, what it sent to Claude, the
  decision model, kaneo and the tools and what came back, what the avatar said and did, and every
  error. Of the
  kaneo board, only the open tasks are kept. Keys are never written. The log stays on your computer;
  it holds task titles and descriptions, so look through it before you share it. The oldest days are
  deleted once it takes more than 200 MB.

### Settings

`Settings…` in the menu has these fields:

- Tasks from kaneo: `Address`, `Project ID` and `API key` of the project. Leave them empty to use seien's own
  list alone.
- What the avatar says: `API`, `Address`, `API key` and `Model` of the model that writes, and `Instructions` for it.
- What the avatar remembers: `Remember what I tell it, and learn from how I answer`.
- Expressions and motions: `Address`, `Model` and `API key` of the decision model, or
  `Let the model above choose instead`.
- Asking:
  - `Usually ask every (minutes)` and `How much to ask` set how often it asks.
  - `Ask in the morning what the day is for`.
  - `After Start, work along quietly for (minutes)`.
  - `Stay quiet from` … `until` sets the quiet hours for every day.
  - `Stay quiet during calls (Windows only)`, and `Programs that do not count as a call, one per line`.
  - `Let the decision model choose the moment`, and `Also tell it which app I am using`.
  - `Forget when I was asked and how I answered` clears that record.
- Google: the buttons described under Google calendar, `Stay quiet before and during my appointments`,
  `Tell me in the morning what is on today`, `Tell me ten minutes before an appointment starts`,
  `Tell me of a mail that seems to wait for my answer`, `Ask me whether to stop a newsletter I never open`,
  `Go over all new mail for me, and learn what I do not need`, and the calendars that count.
- Looking at my screen: `Let the avatar look at the window I am using`, `Only in these apps, one per line`, and
  `Cheer me on about what I am doing now and then`.
- Diary: `Offer to look back at the day with me`, `From` for the time, `Folder`, and
  `Remember what I say in it, to cheer me on later`.
- Avatar: `Name`, `Move by itself`, and `Glance at the cursor, and react to petting`.
- New versions: `Look for a new version once a day`, and `Also offer release candidates`.
- `Remove the saved key` next to a key deletes that key.

See [which model is used when](docs/models.md) for a diagram, and [how seien behaves toward you](docs/principles.md)
for the rules it keeps (both in Japanese).

## New versions

On Windows, seien looks once a day for a new version on GitHub, and `Check for updates…` in the menu
looks right away. It asks you before it downloads anything and says how large it is: about 1 MB when
only seien changed, or the whole installer when Electron did. It checks the download against the hash in
the release, but the files are not signed. Switch the daily look off in the settings.

Release candidates, such as 0.2.0-rc.1, come out with every change, before the final 0.2.0. A seien that is
a candidate itself also offers the next ones, until you switch `Also offer release candidates` off in the
settings. One that is a final version offers them only after you switch that on.

## Development

- `mise install` installs the tool versions from `.mise.toml`.
- `bun install`
- `node node_modules/electron/install.js` fetches the Electron binary after `bun install`.
- `bun run dev`
- `bun run test`
- `bun run e2e` needs a display on Linux; use `xvfb-run -a bun run e2e`.
- `bun run dist` builds the Windows installer.
- `bun run dist:patch`, on Windows after that, builds `dist/seien-patch.exe`. It replaces only seien's own
  code in an installed copy, about 1 MB instead of a full installer. It refuses to run on a copy with
  another version of Electron.

### Publishing

- **A candidate:** every merge to `main` publishes one. The Release workflow builds and tests it on Windows,
  takes the next number from the tags, and creates the tag and the GitHub release. `package.json` stays as it
  is.
- **A final version:** run the Release workflow by hand on `main` and choose `stable`. It publishes the newest
  candidate, such as 0.2.0-rc.7, as 0.2.0, and refuses if something was merged after it. The merge after that
  publishes 0.3.0-rc.1.
- **Another number:** set `version` in `package.json` to, for example, `1.0.0-rc.0`. Builds that are not
  released carry that number, so that the first candidate counts as newer.
