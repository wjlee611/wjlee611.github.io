// Conference / meetup talks, newest first — one constellation node each (rim:2–4).
export interface Talk {
  /** Hash id suffix: the node id is `talk-${id}`. */
  id: string;
  /** Date label, e.g. '2024/11'. */
  date: string;
  event: string;
  title: string;
  /** One-sentence summary (card + detail lead). */
  summary: string;
  /** Detail bullet points. */
  points: string[];
  /** Optional in-page link to a related project node. */
  related?: { href: string; text: string };
}

export const talks: Talk[] = [
  {
    id: 'flutter-korea-2026',
    date: '2026/11',
    event: 'Flutter Korea 2026',
    title: '첫 프로젝트가 글로벌 앱 런칭이라구요?',
    summary: '입사 후 첫 프로젝트로 사우디 MyValet for Diriyah를 출시하기까지의 경험을 Flutter Track에서 발표했습니다.',
    points: ['2026년 11월 7일, AWS Korea(서울) · 주최 Flutter Seoul', 'Flutter Track 세션'],
    related: { href: '#project-myvalet-ops', text: 'MyValet 발렛 운영 앱' },
  },
  {
    id: 'open-stage-2025',
    date: '2025/04',
    event: 'Flutter Seoul Open Stage',
    title: 'Bloc 클린 아키텍처 구현기',
    summary: '페이지 간 데이터 동기화 문제를 Usecase stream으로 풀어낸 Bloc 클린 아키텍처 구현 과정을 발표했습니다.',
    points: [
      'GDSC 시절 RealWorld 클론 코딩에서 만난 페이지 간 데이터 동기화 문제',
      'Bloc 공식문서의 Connecting Blocs through Domain과 Flutter 팀 아키텍처 가이드 비교',
      'Usecase로 1-shot API 응답을 stream으로 바꿔 여러 Bloc이 같은 상태를 구독',
      '선제적 UI 업데이트와 실패 시 롤백, bottomSheet · dialog · isolate까지 동기화',
    ],
    related: { href: '#project-flutter-bloc-clean-architecture', text: 'flutter_bloc_clean_architecture' },
  },
  {
    id: 'open-stage-2024',
    date: '2024/11',
    event: 'Flutter Seoul 2024 Open Stage',
    title: '분명 하라는 대로 했는데… 이게 왜 안되지',
    summary: '신입 개발자 시절 겪은 Flutter 문제들을 프레임워크 소스까지 따라가며 해결한 과정을 발표했습니다.',
    points: [
      'bottomSheet 아래 context에서 MediaQuery 패딩이 0으로 초기화되는 문제',
      'SliverAppBar와 SliverFillRemaining의 크기 계산 — constraints.overlap으로 해결',
      '31만 줄 JSON을 isolate에서 파싱해 화면 버벅임 해소 (Arkhive)',
      '끝까지 스크롤되지 않는 화면, 키보드에 가려지는 텍스트 필드',
    ],
    related: { href: '#project-arkhive', text: 'Arkhive' },
  },
];
