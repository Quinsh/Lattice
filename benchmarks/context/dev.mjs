// Synthetic notebook of a part-time radio producer with a small pottery studio.
// Capture order follows writing order over three weeks. Each item is distinct.
export const book = {
 c1: "# First wheel lesson\n\nWhy is the lip of the clay bowl uneven if I keep my fingertips still?",
 r1: "# Night buses, episode four\n\nRecord the last driver on the Orange Loop. Need permission to use the stop announcement as the opening sound. #afterhours",
 k1: "할머니의 유자청\n껍질을 얇게 썰고 설탕은 과일과 같은 무게로 넣기.",
 a1: "- [ ] Call landlord about the damp patch just above the kitchen window. First appeared after Sunday's storm.",
 o1: "Version 3 of the annual report is printed. Leave the spare copy at reception.",
 b1: "# Quarry trail by bike\n\nCan I take the gravel shortcut with both panniers? A full load sways when I descend.",
 c2: "Instructor says the wobbly rim comes from centering. Brace left elbow against hip and slow the wheel before bringing up the wall.",
 t1: "- [ ] Send the community board my count of riders left behind at Cedar Street. Add a column for bicycles.",
 j1: "舞臺左邊的燈壞了。週五排練前要借一盞新的。",
 r2: "Orange Loop sound log / reel 12\n00:42 doors closing\n03:18 the driver whistles at the depot\n05:50 three seats creaking in rhythm",
 h1: "# Brass choir on Friday\n\nDress rehearsal 5:45 at the small theatre. Put the sheet music on the stand before they focus the stage lights.",
 o2: "- [ ] Buy oat milk",
 a2: "# Visit from maintenance\n\nThey resealed the upstairs skylight. Check the ceiling by the sink next time it rains and send photos if it is wet.",
 k2: "Yuja tea for winter market\nMy bottled citron syrup is too bitter. Try peeling off the white pith before slicing.",
 b2: "On the Quarry ride I moved the stove from the rear bag to the fork rack. No more fishtailing downhill.",
 p1: "# Rain over the depot\n\nA short poem about an empty parcel cart and the echo of a closing gate.",
 h2: "- [ ] Repair the broken clip on the brass choir's music stand. See [[Brass choir on Friday]].",
 s1: "Cedar chest restoration\nTry beeswax on a hidden corner before coating the lid.",
 c3: "물레에서 그릇을 만들 때 점토의 중심을 먼저 잡는다. 팔꿈치를 몸에 붙이기.",
 b3: "採石場小徑下週會封閉。星期六騎單車要改走河岸。",
 n1: "Log book\nBus to work, $2.75. Lunch, $8.20. Cable, $14.50. Reconcile at end of month.",
 a3: "Dear Mr. Wu,\n\nThe water stain in my apartment has spread despite the repair. Can we schedule a second inspection before the next rain?",
 r3: "- [x] Got transit office sign-off on the recorded announcement. Email goes in the rights folder for [[Night buses, episode four]].",
 v1: "# Quilt colors\n\nOrange against dusty teal reads like rust. Leave two cream strips around the central square.",
 t2: "Backup for Cedar Street testimony\nBetween 8 and 9, three full buses skipped the stop. Totals are on the last page of the notebook.",
 h3: "Friday sound check\nThe trombones drown out the spoken intro. Move the narrator's mic downstage after rehearsal.",
 o3: "The spare studio key is under the copy of the annual report on my desk.",
 c4: "# Slip test 7\n\nBlack pigment underneath clear glaze disappears in the hottest part of the kiln. Mark the new sample tiles with an X.",
 k3: "유자 껍질 안쪽 흰 부분을 긁어낸 두 번째 유자청은 덜 쓰다. 병 다섯 개 완성!",
 r4: "편집실 메모\n막차 운전기사 인터뷰 앞에 버스 안내 방송을 넣으면 좋겠다. #afterhours",
 b4: "- [ ] Pick up rain covers for the panniers before the Quarry trip.",
 i1: "# Library display\n\nMake an A3 sign for the volunteer desk. Print their logo on plain white paper.",
 v2: "Binding length = twice the sum of the blanket's width and height plus a handspan. Need more of the orange fabric.",
 a4: "- [ ] Call the landlord about the damp patch above the kitchen window. First appeared after Sunday's storm.",
 e1: "Only one of the tea tins actually seals. Put rubber bands around the others until the replacements arrive.",
 l1: "Packing slip for the radio order accidentally went through the wash. Ask the shop for a receipt.",
 t3: "公聽會發言\n雪松街早上八點的公車客滿，好多人上不了車。建議加開一班。",
 o4: "- [ ] Buy oat milk",
 r5: "Producer handoff\nThe sponsor needs the first minute of #afterhours by Tuesday. Export a clean intro without the music.",
 s2: "木箱翻修\n在蓋子的內側試了蜂蠟，乾了以後顏色太深。",
 c5: "- [ ] Move the black glaze samples to the cooler lower shelf. Label says [[Slip test 7]].",
 x1: "Dentist appointment moved to 3:30 Thursday. Check the calendar again in the morning.",
 x2: "What would a lullaby sound like if nobody were allowed to sing the same pitch twice?",
 x3: "두꺼운 양말은 회색 가방에 넣어 뒀다.",
 x4: "The old orange cat by the window fell asleep on the morning paper.",
 x5: "港口邊的小店只收現金，記得帶零錢。",
 x6: "Using the wheel on the mouse to scrub back through a recording is slower than the arrow keys.",
 x7: "Tuesday",
 x8: "Replacing the tubeless valve on the commuter bicycle stopped the slow leak.",
 x9: "Replace the lamp above the kitchen sink. A warmer shade this time.",
};
// Symmetric relevance, excluding authored direct links and backlinks.
// Each strong pair has an answer, outcome, or next step in the same activity.
// Each adjacent pair is useful context in a specific project, without an
// immediate follow-up. A shared word, general domain or place alone is not
// useful. Redundant reminders are topical but add nothing. All other pairs
// are distracting to surface in the reader. No inference from similarity.
export const strong = [
 "c1 c2","c1 c3","c2 c3", "r1 r2","r1 r4","r2 r4","r3 r4","r4 r5",
 "k1 k2","k2 k3","k1 k3", "a1 a2","a1 a3","a2 a3","a2 a4","a3 a4",
 "b1 b2","b1 b3","b3 b4", "t1 t2","t1 t3","t2 t3", "j1 h1","h1 h3",
 "v1 v2","s1 s2",
];
export const adjacent = [
 "r1 r5","r2 r3","r2 r5","r3 r5", "b1 b4","b2 b3","b2 b4",
 "h2 h3","h2 j1","j1 h3",
];
export const redundant = ["o2 o4","a1 a4"];
export const authored = ["r1 r3","h1 h2","c4 c5"];
// Evaluate both backends as shipped, no thresholding, one pass. Score the first
// non-explicit result and the first three, descending edge strength, descending
// raw cosine then stable ID. No edges means abstention. Report directed counts,
// silence, and per-card risk separately. This is exploratory qualitative evidence.
