// Contributions to other people's open source (my own packages are projects).
export interface ContributeCommit {
  /** Short commit hash shown as the link label. */
  name: string;
  href: string;
  /** Multi-line description; render lines split on '\n'. */
  content: string;
}

export interface Contribute {
  packageName: string;
  packageHref: string;
  commits: ContributeCommit[];
}

export const contributes: Contribute[] = [
  {
    packageName: 'bloc',
    packageHref: 'https://pub.dev/packages/bloc',
    commits: [
      {
        name: '9aaa806',
        href: 'https://github.com/felangel/bloc/commit/9aaa8064537a5a3a66e20ab19019ce97139eaca3',
        content:
          'bloc 라이브러리 공식문서 한국어 번역본을 제작했습니다.\nbloc의 철학을 알리면서 이해하기 쉽도록 번역하기 위해 노력했습니다.',
      },
    ],
  },
  {
    packageName: 'flutter_flavorizr',
    packageHref: 'https://pub.dev/packages/flutter_flavorizr',
    commits: [
      {
        name: 'f58d671',
        href: 'https://github.com/AngeloAvv/flutter_flavorizr/commit/f58d6716f5f9bb20e9ac990a2dfd6fe22742047a',
        content:
          'Flutter 3.29에서 Android 기본 빌드 파일이 build.gradle.kts로 바뀐 것에 맞춰 코드 생성을 지원했습니다.\nGroovy/Kotlin DSL용 프로세서를 나누고 kts 문법 생성과 테스트 코드를 추가해, 메인테이너와 리뷰를 주고받으며 반영되었습니다.',
      },
    ],
  },
];