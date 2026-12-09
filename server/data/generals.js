/**
 * 한중 공방전 (217~219) 촉한·조위 장수 데이터 및 역사적 비대칭 병력 편제
 * - 촉한 (유비군): 초반 공세 총 80,000명 (야전 5개군 55,000명 + 본영/성도 예비 25,000명)
 * - 조위 (초기 주둔군): 초반 방어 총 50,000명 (야전 5개군 38,000명 + 장안 예비 12,000명)
 * - 조위 (중후반 조조 친정 본대): 제 60일(또는 하후연 전사/남정 함락 시 조기 남하) 추가 100,000명 합류!
 *   (친정 야전군 3개 65,000명 + 장안 본영 예비 +35,000명 = 100,000명)
 */

const GENERALS = {
  // === 촉한 (SHU) ===
  liu_bei: {
    id: "liu_bei",
    name: "유비",
    faction: "SHU",
    isCommanderInChief: true,
    stats: { leadership: 88, might: 76, intelligence: 82 },
    baseLoyalty: 100,
    personality: "신중하고 인덕을 중시하나 8만 대군을 이끌고 한중 탈환에 총력을 기울이는 총사령관.",
    traits: [{ id: "benevolent", name: "인덕(사기회복)" }],
    patienceDays: 999
  },
  huang_zhong: {
    id: "huang_zhong",
    name: "황충",
    faction: "SHU",
    stats: { leadership: 89, might: 95, intelligence: 68 },
    baseLoyalty: 95,
    personality: "노익장을 과시하며 정면 돌파와 고지 점령(정군산)을 즐기는 맹장. 궁술과 산악전에 능하다.",
    traits: [
      { id: "sharpshooter", name: "신궁(궁병+18%)" },
      { id: "mountain_master", name: "산악맹공" }
    ],
    patienceDays: 1.1,
    preferredTactics: ["ATTACK", "SIEGE", "AMBUSH"]
  },
  fa_zheng: {
    id: "fa_zheng",
    name: "법정",
    faction: "SHU",
    stats: { leadership: 80, might: 52, intelligence: 96 },
    baseLoyalty: 92,
    personality: "기습·화공·적 허점 간파에 천재적인 책사. 적 보급선과 고립된 적장을 날카롭게 노린다.",
    traits: [
      { id: "fire_master", name: "화공기략(화공+25%)" },
      { id: "ambush_genius", name: "기습간파" }
    ],
    patienceDays: 1.0,
    preferredTactics: ["FIRE_ATTACK", "AMBUSH", "RAID_SUPPLY"]
  },
  zhang_fei: {
    id: "zhang_fei",
    name: "장비",
    faction: "SHU",
    stats: { leadership: 90, might: 98, intelligence: 62 },
    baseLoyalty: 99,
    personality: "성격이 급하고 저돌적이나 실제 전술 감각이 뛰어나 하변을 거점으로 적 측후방과 보급로를 과감히 찌른다.",
    traits: [
      { id: "fierce_charge", name: "만부부당(돌격+20%)" },
      { id: "raider", name: "보급교란" }
    ],
    patienceDays: 0.85,
    preferredTactics: ["ATTACK", "RAID_SUPPLY", "SIEGE"]
  },
  ma_chao: {
    id: "ma_chao",
    name: "마초",
    faction: "SHU",
    stats: { leadership: 91, might: 97, intelligence: 64 },
    baseLoyalty: 84,
    personality: "서량 철기병의 명장. 고속 기동으로 하변~진창 방면 적 보급로를 유린하고 후방을 타격한다.",
    traits: [
      { id: "xiliang_cavalry", name: "서량철기(기병+20%)" },
      { id: "raider", name: "후방타격" }
    ],
    patienceDays: 0.9,
    preferredTactics: ["RAID_SUPPLY", "ATTACK"]
  },
  zhao_yun: {
    id: "zhao_yun",
    name: "조운",
    faction: "SHU",
    stats: { leadership: 93, might: 96, intelligence: 81 },
    baseLoyalty: 100,
    personality: "침착하고 담대한 명장. 아군 보급선 수호와 적 보급창 급습에 능숙하며 무리하지 않는다.",
    traits: [
      { id: "iron_discipline", name: "일신시담(방어+15%)" },
      { id: "escort", name: "치중호위" }
    ],
    patienceDays: 1.35,
    preferredTactics: ["DEFEND", "AMBUSH", "ATTACK"]
  },
  wei_yan: {
    id: "wei_yan",
    name: "위연",
    faction: "SHU",
    stats: { leadership: 89, might: 92, intelligence: 76 },
    baseLoyalty: 82,
    personality: "과감하고 독자적인 판단을 즐기는 맹장. 미창도·자오곡처럼 대담한 측면 강습과 공성에 강하다.",
    traits: [
      { id: "siege_breaker", name: "선봉공성(공성+22%)" },
      { id: "bold", name: "과감돌파" }
    ],
    patienceDays: 0.95,
    preferredTactics: ["SIEGE", "ATTACK", "FIRE_ATTACK"]
  },
  zhuge_liang: {
    id: "zhuge_liang",
    name: "제갈량",
    faction: "SHU",
    stats: { leadership: 95, might: 55, intelligence: 100 },
    baseLoyalty: 100,
    personality: "성도에서 군량과 증원병을 조달하며 화공과 진법 운용에 통달한 승상.",
    traits: [
      { id: "logistics_master", name: "목우유마(보급+25%)" },
      { id: "fire_master", name: "화공기략" }
    ],
    patienceDays: 1.5,
    preferredTactics: ["FIRE_ATTACK", "DEFEND", "SIEGE"]
  },
  wu_lan: {
    id: "wu_lan",
    name: "오란",
    faction: "SHU",
    stats: { leadership: 78, might: 81, intelligence: 65 },
    baseLoyalty: 88,
    personality: "하변 전선의 선봉 별동대장. 과감한 정찰과 기습에 능하다.",
    traits: [{ id: "raider", name: "선봉정찰" }],
    patienceDays: 1.0,
    preferredTactics: ["RAID_SUPPLY", "ATTACK"]
  },
  yan_yan: {
    id: "yan_yan",
    name: "엄안",
    faction: "SHU",
    stats: { leadership: 82, might: 83, intelligence: 74 },
    baseLoyalty: 88,
    personality: "노련한 수성과 파서·미창도 보급선 유지 전문가.",
    traits: [{ id: "fortify", name: "견수" }],
    patienceDays: 1.4,
    preferredTactics: ["DEFEND", "RESUPPLY"]
  },

  // === 조위 (WEI) ===
  cao_cao: {
    id: "cao_cao",
    name: "조조",
    faction: "WEI",
    isCommanderInChief: true,
    stats: { leadership: 97, might: 78, intelligence: 94 },
    baseLoyalty: 100,
    personality: "초반 5만 주둔군으로 한중 거점을 버티다 중후반 10만 친정 대군으로 대반격을 노리는 난세의 간웅.",
    traits: [{ id: "grand_tactician", name: "위무병법" }],
    patienceDays: 999
  },
  xiahou_yuan: {
    id: "xiahou_yuan",
    name: "하후연",
    faction: "WEI",
    stats: { leadership: 90, might: 93, intelligence: 67 },
    baseLoyalty: 98,
    personality: "한중 도호장군. 삼일 오백리의 속전속결 명장으로 정군산~한중 방면을 고속 기동하며 적을 압박한다.",
    traits: [
      { id: "swift_march", name: "질풍행군(이속+18%)" },
      { id: "sharpshooter", name: "속사궁기" }
    ],
    patienceDays: 0.85,
    preferredTactics: ["ATTACK", "RAID_SUPPLY"]
  },
  zhang_he: {
    id: "zhang_he",
    name: "장합",
    faction: "WEI",
    stats: { leadership: 92, might: 90, intelligence: 82 },
    baseLoyalty: 92,
    personality: "지형을 읽는 눈이 탁월한 백전노장. 수적 열세 속 산악·관문 방어와 기습 차단에 매우 능숙하다.",
    traits: [
      { id: "terrain_master", name: "지형통달(지형방어+18%)" },
      { id: "mountain_master", name: "산악전" }
    ],
    patienceDays: 1.25,
    preferredTactics: ["DEFEND", "AMBUSH", "SIEGE"]
  },
  xu_huang: {
    id: "xu_huang",
    name: "서황",
    faction: "WEI",
    stats: { leadership: 92, might: 91, intelligence: 78 },
    baseLoyalty: 96,
    personality: "군율이 엄격하고 양평관·마명각 정면 방어와 반격 공성전에 강한 주아부급 명장.",
    traits: [
      { id: "siege_breaker", name: "장구직입(공성+20%)" },
      { id: "iron_discipline", name: "엄정군율" }
    ],
    patienceDays: 1.3,
    preferredTactics: ["DEFEND", "SIEGE", "ATTACK"]
  },
  cao_hong: {
    id: "cao_hong",
    name: "조홍",
    faction: "WEI",
    stats: { leadership: 84, might: 86, intelligence: 68 },
    baseLoyalty: 98,
    personality: "북쪽에서 남하해 하변의 장비·마초군을 저지하고 촉군 서북 보급로를 역습하는 기동장.",
    traits: [
      { id: "raider", name: "기동교란" },
      { id: "fierce_charge", name: "결사돌격" }
    ],
    patienceDays: 1.0,
    preferredTactics: ["RAID_SUPPLY", "ATTACK"]
  },
  sima_yi: {
    id: "sima_yi",
    name: "사마의",
    faction: "WEI",
    stats: { leadership: 94, might: 66, intelligence: 98 },
    baseLoyalty: 86,
    personality: "인내심이 깊고 화공·보급 차단·매복으로 적을 고사시키며 조조 본대 합류까지 버티는 냉혹한 전략가.",
    traits: [
      { id: "fire_master", name: "화공기략(화공+25%)" },
      { id: "logistics_master", name: "병참통제" }
    ],
    patienceDays: 1.4,
    preferredTactics: ["FIRE_ATTACK", "AMBUSH", "DEFEND"]
  },
  guo_huai: {
    id: "guo_huai",
    name: "곽회",
    faction: "WEI",
    stats: { leadership: 86, might: 75, intelligence: 87 },
    baseLoyalty: 94,
    personality: "현장 임기응변과 보급로 방어, 위기 수습에 탁월한 장수.",
    traits: [
      { id: "fortify", name: "임기응변" },
      { id: "escort", name: "보급수호" }
    ],
    patienceDays: 1.25,
    preferredTactics: ["DEFEND", "RESUPPLY", "AMBUSH"]
  },
  cao_xiu: {
    id: "cao_xiu",
    name: "조휴",
    faction: "WEI",
    stats: { leadership: 83, might: 82, intelligence: 74 },
    baseLoyalty: 99,
    personality: "천리구라 불리는 조조의 친위 기병장. 하변 전선에서 촉군의 기습을 간파했다.",
    traits: [{ id: "xiliang_cavalry", name: "호표기(기병+15%)" }],
    patienceDays: 1.05,
    preferredTactics: ["RAID_SUPPLY", "ATTACK"]
  },

  // === 조조 친정 본대 (중후반 10만 증원 합류 장수) ===
  cao_zhen: {
    id: "cao_zhen",
    name: "조진",
    faction: "WEI",
    isExpeditionGeneral: true,
    stats: { leadership: 91, might: 86, intelligence: 80 },
    baseLoyalty: 99,
    personality: "조조 친정 본대 호표기 중군을 통솔하는 맹장. 대병력으로 정면을 압도한다.",
    traits: [
      { id: "xiliang_cavalry", name: "호표기(기병+18%)" },
      { id: "iron_discipline", name: "친정중군" }
    ],
    patienceDays: 1.1,
    preferredTactics: ["ATTACK", "SIEGE"]
  },
  xu_chu: {
    id: "xu_chu",
    name: "허저",
    faction: "WEI",
    isExpeditionGeneral: true,
    stats: { leadership: 82, might: 97, intelligence: 48 },
    baseLoyalty: 100,
    personality: "조조 친위대 호치. 적의 선봉과 보급 습격군을 무력으로 분쇄한다.",
    traits: [{ id: "fierce_charge", name: "호치돌격(+20%)" }],
    patienceDays: 0.9,
    preferredTactics: ["ATTACK"]
  },
  pang_de: {
    id: "pang_de",
    name: "방덕",
    faction: "WEI",
    isExpeditionGeneral: true,
    stats: { leadership: 87, might: 94, intelligence: 70 },
    baseLoyalty: 92,
    personality: "백마장군이라 불리는 결사 돌격 기병장. 관중에서 한중으로 쾌속 남하해 촉군 보급선과 선봉을 분쇄한다.",
    traits: [
      { id: "xiliang_cavalry", name: "백마철기(기병+20%)" },
      { id: "raider", name: "강습돌파" }
    ],
    patienceDays: 0.9,
    preferredTactics: ["ATTACK", "RAID_SUPPLY"]
  },
  yu_jin: {
    id: "yu_jin",
    name: "우금",
    faction: "WEI",
    isExpeditionGeneral: true,
    stats: { leadership: 88, might: 82, intelligence: 76 },
    baseLoyalty: 90,
    personality: "엄정한 군율로 조조 친정 대군의 공성 및 치중 보급을 통제하는 노장.",
    traits: [
      { id: "siege_breaker", name: "의중공성(공성+20%)" },
      { id: "escort", name: "대군치중" }
    ],
    patienceDays: 1.35,
    preferredTactics: ["SIEGE", "DEFEND"]
  }
};

// === 개전 시 초기 배치 ===
// 촉한 (SHU): 야전 55,000 + 예비 25,000 = 총 80,000명 (초반 공세 우위)
// 조위 (WEI): 야전 38,000 + 예비 12,000 = 총 50,000명 (초반 한중 거점 장악 수비)
const INITIAL_ARMIES = [
  // === 촉한 (SHU) 야전군 합계: 55,000명 ===
  {
    unitId: "shu_huang_zhong",
    unitName: "황충 선봉군",
    faction: "SHU",
    commanderId: "huang_zhong",
    deputyId: "fa_zheng",
    castleId: "mamingge",
    composition: {
      cavalry: 1200,
      eliteCavalry: 600,
      infantry: 4000,
      eliteInfantry: 2000,
      archers: 2600,
      eliteArchers: 1400,
      supplyTroops: 1200
    }, // 13,000명
    supplies: 22000,
    commandMode: "PLAN_FOLLOW",
    standingOrder: "양평관 및 정군산 방면 적 정찰 후 조조 본대 합류 전 고지 탈취"
  },
  {
    unitId: "shu_zhang_fei",
    unitName: "장비 하변군",
    faction: "SHU",
    commanderId: "zhang_fei",
    deputyId: "wu_lan",
    castleId: "xiabian",
    composition: {
      cavalry: 2000,
      eliteCavalry: 1200,
      infantry: 3200,
      eliteInfantry: 1400,
      archers: 1500,
      eliteArchers: 600,
      supplyTroops: 1100
    }, // 11,000명
    supplies: 19000,
    commandMode: "PLAN_FOLLOW",
    standingOrder: "하변 거점 확보 및 북쪽 조홍군 격파·진창도 보급선 압박"
  },
  {
    unitId: "shu_ma_chao",
    unitName: "마초 서량철기",
    faction: "SHU",
    commanderId: "ma_chao",
    deputyId: null,
    castleId: "wudu",
    composition: {
      cavalry: 2800,
      eliteCavalry: 2200,
      infantry: 1200,
      eliteInfantry: 600,
      archers: 1000,
      eliteArchers: 400,
      supplyTroops: 800
    }, // 9,000명
    supplies: 16000,
    commandMode: "DELEGATED",
    standingOrder: "하변~천탕산 서북 산로 기동 및 조위 보급선 타격"
  },
  {
    unitId: "shu_zhao_yun",
    unitName: "조운 본대호위군",
    faction: "SHU",
    commanderId: "zhao_yun",
    deputyId: null,
    castleId: "baishuiguan",
    composition: {
      cavalry: 1800,
      eliteCavalry: 1400,
      infantry: 3000,
      eliteInfantry: 1800,
      archers: 1800,
      eliteArchers: 800,
      supplyTroops: 1400
    }, // 12,000명
    supplies: 21000,
    commandMode: "PLAN_FOLLOW",
    standingOrder: "백수관~금우도 보급선 수호 및 양평관·정군산 전선 증원"
  },
  {
    unitId: "shu_wei_yan",
    unitName: "위연 파중·치중군",
    faction: "SHU",
    commanderId: "wei_yan",
    deputyId: "yan_yan",
    castleId: "bazhong",
    composition: {
      cavalry: 800,
      eliteCavalry: 400,
      infantry: 2800,
      eliteInfantry: 1200,
      archers: 1400,
      eliteArchers: 600,
      supplyTroops: 2800
    }, // 10,000명
    supplies: 22000,
    commandMode: "STRICT",
    standingOrder: "파중에서 미창도 방면 우회 강습 및 전선 군량 수송 대비"
  },

  // === 조위 (WEI) 초기 한중 주둔군 합계: 38,000명 ===
  {
    unitId: "wei_xiahou_yuan",
    unitName: "하후연 한중도독군",
    faction: "WEI",
    commanderId: "xiahou_yuan",
    deputyId: "guo_huai",
    castleId: "dingjunshan",
    composition: {
      cavalry: 1600,
      eliteCavalry: 1200,
      infantry: 2200,
      eliteInfantry: 1000,
      archers: 1400,
      eliteArchers: 800,
      supplyTroops: 800
    }, // 9,000명
    supplies: 16500,
    commandMode: "PLAN_FOLLOW",
    standingOrder: "정군산 고지 수비, 조조 친정 본대 도착까지 촉군 공세 저지"
  },
  {
    unitId: "wei_xu_huang",
    unitName: "서황 양평수비군",
    faction: "WEI",
    commanderId: "xu_huang",
    deputyId: null,
    castleId: "yangpingguan",
    composition: {
      cavalry: 800,
      eliteCavalry: 400,
      infantry: 3200,
      eliteInfantry: 1600,
      archers: 1400,
      eliteArchers: 800,
      supplyTroops: 800
    }, // 9,000명
    supplies: 16500,
    commandMode: "PLAN_FOLLOW",
    standingOrder: "양평관 철벽 사수 및 유비 8만 대군의 한중 진입 지연"
  },
  {
    unitId: "wei_zhang_he",
    unitName: "장합 한중중군",
    faction: "WEI",
    commanderId: "zhang_he",
    deputyId: null,
    castleId: "nanzheng",
    composition: {
      cavalry: 1000,
      eliteCavalry: 600,
      infantry: 2600,
      eliteInfantry: 1200,
      archers: 1200,
      eliteArchers: 600,
      supplyTroops: 800
    }, // 8,000명
    supplies: 15500,
    commandMode: "PLAN_FOLLOW",
    standingOrder: "남정 태수부 사수 및 양평관·정군산 위기 시 기동 증원"
  },
  {
    unitId: "wei_cao_hong",
    unitName: "조홍 서북기동군",
    faction: "WEI",
    commanderId: "cao_hong",
    deputyId: "cao_xiu",
    castleId: "sanguan",
    composition: {
      cavalry: 1800,
      eliteCavalry: 1200,
      infantry: 1000,
      eliteInfantry: 400,
      archers: 700,
      eliteArchers: 300,
      supplyTroops: 600
    }, // 6,000명
    supplies: 12500,
    commandMode: "DELEGATED",
    standingOrder: "산관에서 하변 방면 장비·마초군 저지 및 서북 보급로 교란"
  },
  {
    unitId: "wei_sima_yi",
    unitName: "사마의 포야치중군",
    faction: "WEI",
    commanderId: "sima_yi",
    deputyId: null,
    castleId: "baozhong",
    composition: {
      cavalry: 400,
      eliteCavalry: 200,
      infantry: 1600,
      eliteInfantry: 600,
      archers: 800,
      eliteArchers: 400,
      supplyTroops: 2000
    }, // 6,000명
    supplies: 18500,
    commandMode: "STRICT",
    standingOrder: "포야도 보급선 사수 및 친정 대군 남하를 위한 전방 병참 유지"
  }
];

// 초기 본영 예비 병력 풀
// 촉한: 25,000명 (야전 55,000 + 예비 25,000 = 총 80,000명)
// 조위: 12,000명 (야전 38,000 + 예비 12,000 = 총 50,000명)
const INITIAL_HQ_RESERVES = {
  SHU: {
    cavalry: 3500,
    eliteCavalry: 1500,
    infantry: 8500,
    eliteInfantry: 3000,
    archers: 4500,
    eliteArchers: 1500,
    supplyTroops: 2500
  },
  WEI: {
    cavalry: 1800,
    eliteCavalry: 800,
    infantry: 4000,
    eliteInfantry: 1400,
    archers: 2000,
    eliteArchers: 800,
    supplyTroops: 1200
  }
};

// === 중후반 조조 친정 본대 100,000명 추가 합류 편제 ===
// 야전 3개 대군 (65,000명) + 장안 본영 예비 병력 추가 (35,000명) = 정확히 100,000명!
const CAO_CAO_EXPEDITION_ARMIES = [
  {
    unitId: "wei_exp_cao_zhen",
    unitName: "조조 친정 호표중군",
    faction: "WEI",
    commanderId: "cao_zhen",
    deputyId: "xu_chu",
    castleId: "changan",
    targetCastleId: "nanzheng",
    composition: {
      cavalry: 4000,
      eliteCavalry: 3000,
      infantry: 8500,
      eliteInfantry: 4500,
      archers: 3500,
      eliteArchers: 2000,
      supplyTroops: 2500
    }, // 28,000명
    supplies: 48000,
    commandMode: "PLAN_FOLLOW",
    standingOrder: "조조 친정 중군으로서 포야도를 넘어 한중 분지 대반격 개시"
  },
  {
    unitId: "wei_exp_pang_de",
    unitName: "방덕 친정 선봉철기",
    faction: "WEI",
    commanderId: "pang_de",
    deputyId: null,
    castleId: "yegukou",
    targetCastleId: "yangpingguan",
    composition: {
      cavalry: 5500,
      eliteCavalry: 4000,
      infantry: 3500,
      eliteInfantry: 1500,
      archers: 2000,
      eliteArchers: 1000,
      supplyTroops: 1500
    }, // 19,000명
    supplies: 34000,
    commandMode: "DELEGATED",
    standingOrder: "친정 선봉 철기로 한중 서부와 촉군 보급선을 쾌속 타격"
  },
  {
    unitId: "wei_exp_yu_jin",
    unitName: "우금 친정 대치중·공성군",
    faction: "WEI",
    commanderId: "yu_jin",
    deputyId: null,
    castleId: "tongguan",
    targetCastleId: "baozhong",
    composition: {
      cavalry: 1200,
      eliteCavalry: 600,
      infantry: 6000,
      eliteInfantry: 2400,
      archers: 2600,
      eliteArchers: 1200,
      supplyTroops: 4000
    }, // 18,000명
    supplies: 42000,
    commandMode: "PLAN_FOLLOW",
    standingOrder: "친정 본대 군량 수송 및 탈환 공성전 지원"
  }
];

const CAO_CAO_EXPEDITION_RESERVES = {
  cavalry: 6000,
  eliteCavalry: 3000,
  infantry: 11000,
  eliteInfantry: 4500,
  archers: 5000,
  eliteArchers: 2500,
  supplyTroops: 3000
}; // 35,000명

module.exports = {
  GENERALS,
  INITIAL_ARMIES,
  INITIAL_HQ_RESERVES,
  CAO_CAO_EXPEDITION_ARMIES,
  CAO_CAO_EXPEDITION_RESERVES
};
