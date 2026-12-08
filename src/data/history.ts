// Ported from legacy/src/components/portfolio/history/PortfolioHistory.tsx.
export interface HistoryItem {
  /** Date label, e.g. '2018/12' or '~2025/02'. */
  title: string;
  body: string;
}

export const history: HistoryItem[] = [
  { title: '2018/12', body: '부흥고등학교 과학중점반 졸업' },
  { title: '2019/03', body: '광운대학교 입학' },
  { title: '2022/03', body: '전국 연합 동아리 UMC 2기' },
  { title: '2022/04', body: '육군 1사단 12연대 병장 만기 전역' },
  { title: '2023/07', body: 'GDSC KW 1기 App Core' },
  { title: '2023/08', body: 'Arkhive 서비스 Release' },
  { title: '2024/05', body: 'immersion 창업팀 합류' },
  { title: '~2025/02', body: '학과 수석 3회' },
  { title: '~2025/02', body: '학과 차석 2회' },
];