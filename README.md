# Winter Wrap-Up Live

A live winter trivia game played on phones, Kahoot-style, that runs entirely as a website.

- **Host (projector):** open `host.html`. It shows a QR code, the join link and a 6-digit PIN.
- **Students:** scan the QR code or open the site, enter the PIN and a nickname.

The game runs in the host's browser tab. Phones talk to it through free public message relays over secure web connections (HiveMQ, shiftr.io and EMQX, tried in that order), so students can use school Wi-Fi or cellular data.

## Hosting tips

- Keep the host tab open and the laptop awake until the game ends. If you refresh it by accident, it picks up the same PIN and scores, and phones reconnect automatically.
- Music: the host screen plays original music and sound effects (generated live in the browser). Click the music button at the bottom left to start the sound, which browsers require once per visit. Press M to mute or unmute.
- Each question has a 15-second timer, with ticks in the last 5 seconds.
- Space, Enter or → moves to the next screen. In the lobby, click a name to remove that player.
- Editing questions: change `questions.json`. `answer` is 0 for A, 1 for B, 2 for C, 3 for D, and `time` is in seconds.
- Scoring: a correct answer is worth 500–1000 points, more for faster answers, plus up to +500 for an answer streak.
