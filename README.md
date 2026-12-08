# woong-pool

Astro 정적 사이트.

## 기술 스택

- [Astro](https://astro.build) — 정적 사이트 생성기
- [MDX](https://mdxjs.com) — 마크다운 기반 글
- [Tailwind CSS v4](https://tailwindcss.com) — 스타일링
- [Expressive Code](https://expressive-code.com) — 코드 하이라이팅

## 시작하기

```sh
npm install
npm run dev      # 개발 서버
npm run build    # dist/ 로 빌드
npm run preview  # 빌드 결과 미리보기
```

## 글 작성

글은 `posts/<category>/<file>.mdx` 경로에 둔다.

## 배포

- `main` 브랜치에 push하면 `.github/workflows/deploy.yml`이 빌드 후 GitHub Pages로 배포한다.
- GitHub Pages의 소스는 저장소 Settings에서 "GitHub Actions"로 설정되어 있어야 한다.
- 빌드 후 `node scripts/compare-routes.mjs`를 실행하면 `origin/gh-pages`의 기존 사이트와 페이지/앵커/이미지/링크를 비교할 수 있다.
- `scripts/migrate-fences.mjs`는 posts의 코드 블록 fence 표기를 Expressive Code 형식으로 변환했던 일회성 마이그레이션 스크립트다.