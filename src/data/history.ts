// The portfolio timeline: graduation, activities, grades and work.
// Exactly 9 entries, newest first — they fill band:0–8 of the constellation (NOW is band:9).
export interface HistoryItem {
  /** Date label, e.g. '2018/12' or '~2025/02'. */
  title: string;
  body: string;
}

export const history: HistoryItem[] = [
  { title: '2026/10', body: 'MyValet for Diriyah 사우디 정식 출시 (1.0.0)' },
  { title: '2026/09', body: '김포공항 국제선 로봇 발레파킹 서비스 개시' },
  { title: '2025/10', body: '국내 최초 로봇발레 서비스 개시(충북) — 관리자 · 키오스크 앱 개발' },
  { title: '2025/02', body: '광운대학교 소프트웨어학부 졸업' },
  { title: '~2025/02', body: '학과 수석 3회 · 차석 2회' },
  { title: '2024/09', body: 'KM Park (전 KM Parking & Space) 입사 — Flutter 모바일 앱 개발' },
  { title: '2023/08', body: 'Arkhive 서비스 출시' },
  { title: '2023/07', body: 'GDSC KW 1기 App Core' },
  { title: '2022/03', body: '전국 연합 동아리 UMC 2기' },
];
