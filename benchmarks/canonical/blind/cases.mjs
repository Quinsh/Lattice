// Judgment file, fixed before running either version. Each case is an independent
// Space. The stable IDs are 2026-06-17@f1, ... @f8 in input order. Counts use
// 1-based note numbers. Keep judgments outside the evaluated browser.
// Each question is [query, expected promoted title or 0, whole phrase hits,
// literal substring hits]. Hit lists are sets. For actual ranked search,
// the promoted title is the desired first note, otherwise any whole phrase
// hit is acceptable. Cases with neither have no preferred first note.
// Each relation is [first, second, eligible for text, direct edge or null].
// Null leaves actual semantic strength unjudged. No model changes permitted.
const id = i => '2026-06-17@f' + i;
const link = (i, label) => '[[' + id(i) + '|' + label + ']]';
const decomp = value => value.normalize('NFD');
export const cases = [
  {name:'ferry', docs:[
    '# '+link(3,'Harbor')+' ledger\n\nSort receipts by boat.',
    '# Fog report\n\nThe harbor closed before sunset.',
    '# Maritime office\n\nDrop off papers on Friday.',
  ], questions:[
    ['harbor led',1,[],[1]], ['Harbor ledger',1,[1],[1]],
    [id(3),0,[1],[1]], ['2026-06-17@f',0,[],[1]],
  ]},
  {name:'festival', docs:[
    '# Solstice survey\n\nCount visitors.',
    '# '+link(3,'Solstice summit')+'\n\nFind a chair for the panel.',
    '# Summer events\n\nCity arts budget.',
  ], questions:[
    ['solstice su',0,[],[1,2]], ['solstice sum',2,[],[2]],
    ['Solstice summit',2,[2],[2]], ['solstice',0,[1,2],[1,2]],
  ]},
  {name:'cabin', docs:[
    '# Birch booklets\n\nProofread the draft.',
    '# Cabin inventory\n\nPack the '+link(3,'Birch')+' booklet before leaving.',
    '# Tree identification\n\nBark, leaf shapes and color.',
  ],questions:[['birch booklet',0,[2],[1,2]], ['birch booklets',1,[1],[1]]]},
  {name:'sculpture', docs:[
    '# Copper foxes\n\nAn illustrated story about metal animals.',
    '# Museum visit\n\nThe copper '+link(3,'fox')+' is lacquered.',
    '# Animal sculptures\n\nCheck the bronze label.',
  ], questions:[['copper fox',0,[2],[1,2]], ['fox is lacquered',0,[2],[2]]]},
  {name:'sound', docs:[
    '# Violet tapes\n\nBuy two rolls for labels.',
    '# Concert archive\n\nTune the '+link(3,'violet')+' '+link(4,'tape')+', then label it.',
    '# Indigo\n\nThe purple reel.',
    '# Cassette stock\n\nOrder more.',
  ],questions:[['violet tape',0,[2],[1,2]], [id(4),0,[2],[2]],['tape, then label',0,[2],[2]]]},
  {name:'film', docs:[
    '# Mosaic trailers\n\nPlay at the screening.',
    '# Route to the theater\n\nExpect the **mosaic**\n'+link(3,'trail')+'!',
    '# Venue map\n\nChoose the paved path.',
  ],questions:[['mosaic trail',0,[2],[1,2]]]},
  {name:'marine', docs:[
    '# Ocean-floor logger\n\nCheck the cable.',
    '# Samples\n\nCollect the '+link(3,'ocean-floor')+' log.',
    '# Diving checklist\n\nThree spare bottles.',
  ],questions:[['ocean-floor log',0,[2],[1,2]],['ocean-floor log.',0,[2],[2]]]},
  {name:'escaped', docs:[
    '# Garden rooms\n\nChoose wall colors.',
    '# Syntax\n\nAn escaped \\'+link(3,'Garden')+' room is source text.',
    '# Plant list\n\nSage, thyme, mint.',
  ],questions:[['garden room',1,[],[1]],[id(3),0,[2],[2]]]},
  {name:'sample', docs:[
    '# Meter reports\n\nQuarterly readings.',
    '# Documentation\n\nShow `'+link(3,'Meter')+' report` verbatim.',
    '# Measurement\n\nOld system manual.',
  ],questions:[['meter report',1,[],[1]], [id(3),0,[2],[2]]]},
  {name:'fieldwork', docs:[
    '# Badgers in town\n\nCheck the evening camera.',
    '# Access\n\nPrint [credentials](https://files.example/badge).',
  ],questions:[['badge',0,[2],[1,2]],['badg',1,[],[1,2]]]},
  {name:'espresso', docs:[
    '# '+link(3,'Café')+' stopover\n\nOrder a flat white.',
    '# North station\n\nMeet at the steps.',
    '# Coffee shops\n\nIndoor seating.',
  ],questions:[['Cafe\u0301 sto',1,[],[1]], ['CAFÉ STOPOVER',1,[1],[1]], [id(3)+'|Café',0,[1],[1]]]},
  {name:'music', docs:[
    '# '+link(3,'Piano')+' teacher\n\nLesson on Tuesday.',
    '# Strings\n\nBorrow a cello.',
    '# Lessons\n\nSend tuition.',
  ],questions:[['pi',0,[],[1]], ['pian',1,[],[1]], ['piano teacher',1,[1],[1]]]},
  {name:'craft', docs:[
    '# '+link(3,'紙風車')+'を作る\n\n折り方を調べる。',
    '# 工作教室\n\n材料を準備する。',
    '# 紙細工\n\n色紙と道具。',
  ],questions:[['紙風',0,[1],[1]],['風車を作る',0,[1],[1]]]},
  {name:'warehouse', docs:[
    '# Inventory log\n\n'+'Before restocking, read the label on the outside of every container. '.repeat(38)+
      'Repair the '+link(3,'wind')+' chime over the loading ramp.',
    '# Wind chimes\n\nSales forecast for the next season.',
    '# Roof repairs\n\nSchedule a contractor.',
    '# Instruments\n\nTest the chime at the front desk.',
    '# Energy\n\nWind turbines provide electricity.',
    '# Alarm clock\n\nChoose a softer chime.',
    '# Weather\n\nThe wind was especially strong.',
    '# Recipes\n\nBake a loaf with olives.',
  ],questions:[['wind chime',0,[1],[1,2]],['wind chime over the loading ramp',0,[1],[1]], [id(3),0,[1],[1]]]},
  {name:'photography',docs:['무지개 사진',decomp('무지개 사진'),'가을 소풍',decomp('가을 소풍')],
    relations:[[1,2,true,true],[3,4,true,true],[1,3,false,false],[1,4,false,false],[2,3,false,false],[2,4,false,false]]},
  {name:'transit',docs:['바다 열차','바'+decomp('다 열차'),'달리기 공원',decomp('달리기 공원')],
    relations:[[1,2,true,true],[3,4,true,true],[1,3,false,false],[1,4,false,false],[2,3,false,false],[2,4,false,false]]},
  {name:'school',docs:[decomp('비밀 편지'),decomp('기말 시험'),'공원 산책',decomp('공원')+' 산'+decomp('책')],
    relations:[[1,2,false,false],[1,3,false,false],[1,4,false,false],[2,3,false,false],[2,4,false,false],[3,4,true,true]]},
  {name:'rail',docs:['기차 시간표',decomp('기차 예약'),'준비 운동',decomp('창문 수리')],
    relations:[[1,2,true,null],[1,3,false,false],[1,4,false,false],[2,3,false,false],[2,4,false,false],[3,4,false,false]]},
];
