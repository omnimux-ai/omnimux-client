# Third-Party Notices

## @cocofhu/skillhub

本插件基于 [@cocofhu/skillhub](https://github.com/cocofhu/skillhub)（MIT License）二次开发。

- Fork 基线：tag `v0.2.13`，commit `d9ea8c39fadc2737d04f178fce8420c4c6407f47`（2026-08-20）
- 上游版权声明：

```
MIT License

Copyright (c) 2026 cocofhu

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Unicode 15.1 case folding data

The validator consumes `@unicode/unicode-15.1.0@2.0.2` (npm package declared MIT,
https://github.com/node-unicode/unicode-15.1.0). The underlying Unicode data is
covered by the following Unicode notice, retained separately from the npm
package's MIT declaration. Source: https://www.unicode.org/license.txt (2026-09-08).

```text
UNICODE LICENSE V3

COPYRIGHT AND PERMISSION NOTICE

Copyright © 1991-2026 Unicode, Inc.

NOTICE TO USER: Carefully read the following legal agreement. BY
DOWNLOADING, INSTALLING, COPYING OR OTHERWISE USING DATA FILES, AND/OR
SOFTWARE, YOU UNEQUIVOCALLY ACCEPT, AND AGREE TO BE BOUND BY, ALL OF THE
TERMS AND CONDITIONS OF THIS AGREEMENT. IF YOU DO NOT AGREE, DO NOT
DOWNLOAD, INSTALL, COPY, DISTRIBUTE OR USE THE DATA FILES OR SOFTWARE.

Permission is hereby granted, free of charge, to any person obtaining a
copy of data files and any associated documentation (the "Data Files") or
software and any associated documentation (the "Software") to deal in the
Data Files or Software without restriction, including without limitation
the rights to use, copy, modify, merge, publish, distribute, and/or sell
copies of the Data Files or Software, and to permit persons to whom the
Data Files or Software are furnished to do so, provided that either (a)
this copyright and permission notice appear with all copies of the Data
Files or Software, or (b) this copyright and permission notice appear in
associated Documentation.

THE DATA FILES AND SOFTWARE ARE PROVIDED "AS IS", WITHOUT WARRANTY OF ANY
KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT OF
THIRD PARTY RIGHTS.

IN NO EVENT SHALL THE COPYRIGHT HOLDER OR HOLDERS INCLUDED IN THIS NOTICE
BE LIABLE FOR ANY CLAIM, OR ANY SPECIAL INDIRECT OR CONSEQUENTIAL DAMAGES,
OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS,
WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION,
ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THE DATA
FILES OR SOFTWARE.

Except as contained in this notice, the name of a copyright holder shall
not be used in advertising or otherwise to promote the sale, use or other
dealings in these Data Files or Software without prior written
authorization of the copyright holder.
```

## BGGG Amazon Data

The bundled `catalog/skills/bggg-data-amazon/` package is derived from
https://github.com/binggandata/bggg-skills/tree/1034ee5805f3fd5b010a4f57affa4aa796ab75d5/bggg-data-amazon.
Its complete root MIT notice (Copyright (c) 2026 BGGG) is retained in that
package's `LICENSE`; the upstream scraper MIT notice is retained in
`references/upstream_LICENSE`. Both files travel with the installed directory.
`PROVENANCE.md` records the pinned source and the SKILL.md runtime/path adaptation.
The MIT grants cover software, not rights to collected customer reviews.

## Bundled Skills & Remote Catalog Provenance Audit

As of the Phase 4 skills governance audit (#237), all bundled skills and marketplace
catalog entries carry structured `origin` (`first-party` / `third-party` / `upstream`),
`license`, and `owner` metadata enforced by `scripts/verify-skill-hygiene.mjs`:

- **Redistributed third-party bundled skills**: `catalog/skills/bggg-data-amazon/` (MIT,
  documented above) is the **only** third-party skill bundled in this repository.
- **First-party bundled skills**: all 16 marketplace catalog skills in `catalog/index.json`,
  the `hypit-setup` official-channel onboarding guide in `catalog/bundled-skills.json`
  (which does not redistribute Hypit code or binaries), and all 18 plugin-bundled skills
  declared in `dsh.manifest.json` are OmniMux first-party (`origin: "first-party"`,
  `license: "MIT"`).
- **Remote-only catalog pointers (`source.type: "git"` / `"mcp"`)**: third-party experts,
  suites (e.g. `infometa/workbuddyskills`, `nexscope-ai/Amazon-Skills`), e-commerce skill
  catalog pointers (`xjli360/sealeap-ecommerce-skills`, 195 entries indexed from upstream
  collection `sealeap-amazon-skills` at commit `914f920b368fd73f867e3d03af7e48b9ab1e18ed`,
  MIT License, Copyright (c) 2026 SeaLeap; upstream notices also credit Nexscope AI
  `eCommerce-Skills` MIT and Meta `Robyn` MIT methodology references without code
  redistribution), and MCP server entries in `catalog/index.json` are external references
  (`origin: "third-party"`, `license: "SEE UPSTREAM"` or `"MIT"`) and are not redistributed
  inside this repository.
- **Curated social media, content creation, short-drama, and LinkedIn remote catalog pointers
  (`source.type: "git"`, 130 entries total)**: the following 22 open-source repositories are
  indexed in `catalog/index.json` by pointer only (`origin: "third-party"`, `recommended: false`,
  zero source redistribution inside this repository; installed on demand into `$DSH_HOME/skills/`
  at user request):
  1. `coreyhaines31/marketingskills` (32 entries, `ref: "main"`, baseline commit `7f27586ad939437a79600c5643278073cdbc089d`, `MIT`, Copyright (c) 2025 Corey Haines)
  2. `affaan-m/ECC` (10 entries, `ref: "main"`, baseline commit `4adeee6732a12d1540f49a4d50a38ce8c97f9a53`, `MIT`, Copyright (c) 2026 Affaan Mustafa)
  3. `JimLiu/baoyu-skills` (10 entries, `ref: "main"`, baseline commit `bf1ff076e25f8da4a339eb1c8cf03361fea5ea4c`, `MIT`, Copyright (c) 2026 Jim Liu)
  4. `nexu-io/open-design` (12 entries, `ref: "main"`, baseline commit `de4359c6ee6b4f36f9585b7d6c146e26ccb7f2bf`, `Apache-2.0`)
  5. `cathrynlavery/diagram-design` (1 entry, `ref: "main"`, baseline commit `d493a68c765801dc4dd656f023d30534df41f51a`, `MIT`, Copyright (c) 2025 Cathryn Lavery)
  6. `wshobson/agents` (4 entries, `ref: "main"`, baseline commit `e66c24f24d475dff3d34cc3042038b4003ced44e`, `MIT`, Copyright (c) 2024 Seth Hobson)
  7. `NousResearch/hermes-agent` (2 entries, `ref: "main"`, baseline commit `6d2f66209a34c52533a4dbfdbe996f7dc9b85bc9`, `MIT`, Copyright (c) 2025 Nous Research)
  8. `helloianneo/ian-xiaohei-illustrations` (1 entry, `ref: "main"`, baseline commit `8961915fcdbca57f288ec52b173056501d8a87f2`, `MIT`, Copyright (c) 2026 Ian)
  9. `ZJU-REAL/Easel` (8 entries, `ref: "main"`, baseline commit `a8492956caef629037c837fddcdafbc71b5f456b`, `Apache-2.0`)
  10. `charlie947/social-media-skills` (16 entries, `ref: "main"`, baseline commit `10ca79c0ec0be0f7654d19cd4f0c86b6fa6ed23b`, `MIT`, Copyright (c) 2026 Charlie Hills)
  11. `alchaincyf/huashu-skills` (7 entries, `ref: "master"`, baseline commit `8b10f58ddf788062fe20691d5d798a4d332d3bb9`, `MIT`, Copyright (c) 2026 alchaincyf)
  12. `eternityspring/shuohao-skills` (7 entries, `ref: "main"`, baseline commit `8af10e0ea1a550e4575666884f4deef780bf38ff`, `Apache-2.0`)
  13. `zenstory-ai/drama-skills` (11 entries, `ref: "main"`, baseline commit `028d8698c5ce18d66dba4d6e975fa82fb294869e`, `MIT`, Copyright (c) 2026 drama-skills contributors)
  14. `blader/humanizer` (1 entry, `ref: "main"`, baseline commit `a32f24407364c74c812b43c15926d638bee1e072`, `MIT`, Copyright (c) 2025 Siqi Chen)
  15. `op7418/Humanizer-zh` (1 entry, `ref: "main"`, baseline commit `f4518a8eab97b8bfebc66a89d34320a89bef6930`, `MIT`, Copyright (c) 2026 歸藏)
  16. `alchaincyf/huashu-design` (1 entry, `ref: "master"`, baseline commit `40db3790f842e0cba5898127e7f5b18c558b31aa`, `MIT`, Copyright (c) 2026 alchaincyf)
  17. `alchaincyf/huashu-art-motion` (1 entry, `ref: "main"`, baseline commit `c1ec25f0f632c0bb392e6f92c5a9b535c3b8ba40`, `MIT`, Copyright (c) 2026 alchaincyf)
  18. `s1dashu/ip-as-logo-skill` (1 entry, `ref: "main"`, baseline commit `6e808f31f30f6a358ccacc85cc145573de3f74a2`, `MIT`, Copyright (c) 2026 s1dashu)
  19. `alchaincyf/x-mentor-skill` (1 entry, `ref: "master"`, baseline commit `759036f49564a1a108183141dfa6358f58d1e02a`, `MIT`, Copyright (c) 2026 Huashu)
  20. `mvanhorn/last30days-skill` (1 entry, `ref: "main"`, baseline commit `f9dadcaf1797cf5ed38f2c1eb50841f37c2d46c7`, `MIT`, Copyright (c) 2026 Matt Van Horn)
  21. `op7418/Youtube-clipper-skill` (1 entry, `ref: "main"`, baseline commit `f31f077ee0905c95a510a6f34bbd0c3c85b15129`, `MIT`, Copyright (c) 2026 op7418)
  22. `JuneYaooo/self-media-compliance-review` (1 entry, `ref: "main"`, baseline commit `8121d4835fabafc36e4a8bb7bc7c8cf73b293d79`, `MIT`, Copyright (c) 2026 JuneYaooo)

## 上游同步策略

上游迭代活跃，本 fork 的改动保持「追加式」以降低同步成本。同步上游修复时：
`git diff` 对比基线与本目录的标识符清单（插件 id、路由 `/omnimux-market`、配置文件
`omnimux-market.json`、CSS id、locale key、sidebar action id），手工移植目标修复。
