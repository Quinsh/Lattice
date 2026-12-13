// Keep the native, browser and pan fixtures byte-for-byte comparable.
const prompts = [
  "- [ ] Book the train to Boston and confirm a seat by the window",
  "Review a proof of conditional expectation for the probability seminar",
  "Research idea\n\nCan we find stable partitions of weighted graphs?",
  "Portfolio risk and the covariance of returns",
  "Discuss local search indexing and incremental updates during code review",
  "여행 계획\n서울에서 출발하는 기차표를 예약하기",
  "水彩課\n下週帶畫筆和顏料。",
  "- [x] Schedule the monthly reading group",
  "Compare assignment and transportation problems for the optimization course",
  "Dinner with friends after the concert",
];
export function corpus(size) {
  return Object.fromEntries(Array.from({length: size}, (_, i) => [
    "2026-12-01@" + (i + 1).toString(16).padStart(8, "0"),
    prompts[i % prompts.length] + " · " + (i + 1),
  ]));
}

export const graphPrompts = [
  "# Random walks\n\nHow often does the walker return to the origin?\n\nSee [[Markov chains]] for the seminar.",
  "# Markov chains\n\nLong-run behavior and transition probabilities.\n\n- [ ] Draw a transition diagram\n- [x] Review the recurrence proof",
  "- [ ] Reserve the seminar room for Friday", "서울 여행\n북촌에서 아침 산책",
  "臺北散步\n傍晚到河邊看夕陽。", "Winter light on the river\nTry a longer exposure after sunset.",
  "- [x] Pick up the film scans", "# Reading group\n\nDiscuss random walks and stopping times next week.",
  "Coffee with Mina at 10\nBring the photos from Seoul.",
];

export const fieldworkId = n => "2026-12-01@" + (n + 10).toString(16);
const detail = "\n- **Review** *this* [lab report](https://example.test/report) with the field team. Check the readings for the weekly meeting.";

export function linkedNote(size, kind, i) {
  const other = (i + 1) % size;
  const label = "Fieldwork " + other;
  const link = kind === "missing" ? "[[Missing " + i + "]]"
    : kind === "title" ? "[[" + label + "]]"
    : kind === "plain" ? label : "[[" + fieldworkId(other) + "|" + label + "]]";
  return "# Fieldwork " + i + "\n\nSee " + link + "." + (kind === "long" ? "\n" + detail.repeat(8) : "");
}

export function linkedCorpus(size, kind = "long") {
  return Object.fromEntries(Array.from({length:size}, (_,i) => [fieldworkId(i), linkedNote(size,kind,i)]));
}
