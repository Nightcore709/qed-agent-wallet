# R17 design lane: words in `main`, before and after

The method is `scripts/uiux-shots.ts`'s: the words of `document.querySelector('main').innerText`, split on white space. It counts the names inside a closed
select and text kept for a screen reader, and leaves out what a closed disclosure holds. The count is the same in both themes (before: dark;
after: 1440 and 320 dark, 768 and 375 light; `before/pages.jsonl`, `after/pages.jsonl`). "Parts" are the same count inside one part of the page, at 1440.
A record's address differs between the two seeded stacks: such a page is one row, its id written `<id>`.

| Account | Route | 1440 before | 1440 after | 768 before | 768 after | 375 before | 375 after | 320 before | 320 after | Parts at 1440, before | Parts at 1440, after |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---|
| returning | `/` | 553 | 563 | 553 | 563 | 549 | 559 | 549 | 559 |  |  |
| returning | `/accounts` | 330 | 330 | 330 | 330 | 330 | 330 | 330 | 330 |  |  |
| returning | `/pay` | 513 | 513 | 513 | 513 | 502 | 502 | 502 | 502 |  |  |
| returning | `/pay/repeat/new` | 239 | 136 | 260 | 136 | 260 | 136 | 260 | 136 | composer 221 | composer 117 |
| returning | `/pay/repeat/<id>` | 743 | 743 | 743 | 743 | 743 | 743 | 743 | 743 |  |  |
| returning | `/save` | 476 | 476 | 476 | 476 | 476 | 476 | 476 | 476 |  |  |
| returning | `/save/auto/new` | 134 | 109 | 134 | 109 | 134 | 109 | 134 | 109 |  |  |
| returning | `/save/auto/new?kind=goal` | 390 | 270 | 411 | 270 | 411 | 270 | 411 | 270 | composer 373 | composer 252 |
| returning | `/save/auto/<id>` | 1177 | 1177 | 1177 | 1177 | 1176 | 1176 | 1176 | 1177 |  |  |
| returning | `/save/auto/<id>/amend` | 735 | 384 | 198 | 384 | 198 | 384 | 198 | 384 | composer 713 | composer 365 |
| returning | `/holdings` | 413 | 413 | 345 | 345 | 345 | 345 | 345 | 345 |  |  |
| returning | `/holdings?tab=trade` | 947 | 253 | 948 | 253 | 952 | 260 | 952 | 260 | trade 929, ticket 249 | trade 235, ticket 186 |
| returning | `/holdings?tab=research` | 288 | 281 | 288 | 281 | 288 | 281 | 288 | 281 |  |  |
| returning | `/holdings?tab=automate` | 341 | 341 | 341 | 341 | 341 | 341 | 341 | 341 |  |  |
| returning | `/holdings?market=china-hk` | 1157 | 1138 | 1157 | 1138 | 1157 | 1138 | 1157 | 1138 |  |  |
| returning | `/holdings/regular/new` | 604 | 299 | 625 | 299 | 625 | 299 | 625 | 299 | composer 586 | composer 280 |
| returning | `/holdings/regular/new?kind=swp` | 791 | 446 | 812 | 446 | 812 | 446 | 812 | 446 | composer 773 | composer 427 |
| returning | `/holdings/regular/<id>` | 993 | 994 | 993 | 994 | 988 | 988 | 988 | 989 |  |  |
| returning | `/holdings/lab` | 615 | 615 | 615 | 615 | 615 | 615 | 615 | 615 |  |  |
| returning | `/holdings/lab/stress` | 195 | 195 | 195 | 195 | 195 | 195 | 195 | 195 |  |  |
| returning | `/holdings/idea` | 52 | 52 | 52 | 52 | 52 | 52 | 52 | 52 |  |  |
| returning | `/earn` | 390 | 390 | 387 | 387 | 385 | 385 | 385 | 385 |  |  |
| returning | `/earn/bounties` | 1397 | 1397 | 1397 | 1397 | 1397 | 1397 | 1397 | 1397 |  |  |
| returning | `/protect` | 270 | 263 | 270 | 263 | 270 | 263 | 270 | 263 |  |  |
| returning | `/instructions` | 568 | 568 | 556 | 556 | 556 | 556 | 556 | 556 |  |  |
| returning | `/instructions/new` | 336 | 291 | 336 | 291 | 336 | 291 | 336 | 291 |  |  |
| returning | `/instructions/new?kind=exit` | 522 | 275 | 543 | 275 | 543 | 275 | 543 | 275 | composer 496 | composer 248 |
| returning | `/security` | 660 | 647 | 660 | 647 | 660 | 647 | 660 | 647 |  |  |
| returning | `/your-data` | 474 | 507 | 474 | 507 | 474 | 507 | 474 | 507 |  |  |
| returning | `/vault` | 889 | 876 | 889 | 876 | 889 | 876 | 889 | 876 | wallet_first 142 | lead 92 |
| returning | `/vault/mandate` | 548 | 530 | 548 | 530 | 548 | 530 | 548 | 530 |  |  |
| returning | `/vault/treasury` | 1080 | 1062 | 1080 | 1062 | 1080 | 1062 | 1080 | 1062 |  |  |
| returning | `/vault/convert` | 511 | 493 | 511 | 493 | 511 | 493 | 511 | 493 |  |  |
| returning | `/vault/policy` | 435 | 417 | 435 | 417 | 435 | 417 | 435 | 417 |  |  |
| returning | `/vault/records` | 748 | 959 | 770 | 943 | 770 | 943 | 770 | 943 |  |  |
| returning | `/vault/lab` | 330 | 312 | 330 | 312 | 330 | 312 | 330 | 312 |  |  |
| returning | `/vault/runs` | 497 | 479 | 497 | 479 | 497 | 479 | 497 | 479 |  |  |
| returning | `/vault/job/<id>` | 193 | 193 | 193 | 193 | 193 | 193 | 193 | 193 |  |  |
| returning | `/safeguards` | 133 | 133 | 133 | 133 | 133 | 133 | 133 | 133 |  |  |
| returning | `/notifications` | 445 | 580 | 468 | 580 | 468 | 580 | 468 | 580 |  |  |
| returning | `/readiness` | 2038 | 1969 | 2038 | 1969 | 2190 | 2121 | 2190 | 2121 |  |  |
| returning | `/activity` | 309 | 309 | 309 | 309 | 309 | 304 | 309 | 304 | activity_find 15 | activity_find 15 |
| returning | `/passbook` | 597 | 597 | 597 | 597 | 615 | 615 | 615 | 615 |  |  |
| returning | `/tax` | 1089 | 1089 | 1089 | 1089 | 1089 | 1089 | 1089 | 1089 |  |  |
| returning | `/evidence` | 531 | 531 | 531 | 531 | 437 | 437 | 437 | 437 |  |  |
| returning | `/evidence/<case>` | 181 | 255 | 181 | 255 | 181 | 255 | 181 | 255 |  |  |
| returning | `/record/<id>` | 162 | 199 | 162 | 199 | 162 | 199 | 162 | 199 |  |  |
| returning | `/record/<id>/pack` | 611 | 27 | 611 | 27 | 611 | 27 | 611 | 27 |  |  |
| returning | `/receipts/<id>` | 576 | 445 | 576 | 445 | 576 | 445 | 576 | 445 |  |  |
| returning | `/ask` | 284 | 290 | 210 | 215 | 197 | 202 | 197 | 202 |  |  |
| returning | `/more` | 80 | 80 | 80 | 80 | 80 | 80 | 80 | 80 |  |  |
| returning | `/business` | 108 | 108 | 108 | 108 | 108 | 108 | 108 | 108 |  |  |
| returning | `/business/services` | 238 | 242 | 238 | 242 | 238 | 242 | 238 | 242 |  |  |
| returning | `/workspace` | 233 | 233 | 233 | 233 | 233 | 233 | 233 | 233 |  |  |
| returning | `/workspace/desk` | 853 | 853 | 853 | 853 | 853 | 853 | 853 | 853 |  |  |
| returning | `/settle` | 376 | 376 | 376 | 376 | 376 | 376 | 376 | 376 |  |  |
| returning | `/about` | 70 | 70 | 70 | 70 | 70 | 70 | 70 | 70 |  |  |
| returning | `/judge` | 4028 | 4028 | 4028 | 4028 | 4028 | 4028 | 4028 | 4028 |  |  |
| dollar | `/` | 554 | 542 | 554 | 542 | 550 | 538 | 550 | 538 |  |  |
| dollar | `/accounts` | 177 | 193 | 177 | 193 | 177 | 193 | 177 | 193 |  |  |
| dollar | `/pay` | 371 | 382 | 371 | 382 | 360 | 371 | 360 | 371 |  |  |
| dollar | `/pay/repeat/new` | 217 | 130 | 238 | 130 | 238 | 130 | 238 | 130 | composer 199 | composer 95 |
| dollar | `/save` | 212 | 228 | 212 | 228 | 212 | 228 | 212 | 228 |  |  |
| dollar | `/save/auto/new` | 130 | 121 | 130 | 121 | 130 | 121 | 130 | 121 |  |  |
| dollar | `/save/auto/new?kind=goal` | 390 | 286 | 411 | 286 | 411 | 286 | 411 | 286 | composer 373 | composer 252 |
| dollar | `/holdings` | 126 | 138 | 126 | 138 | 126 | 138 | 126 | 138 |  |  |
| dollar | `/holdings?tab=trade` | 548 | 245 | 554 | 245 | 557 | 245 | 556 | 245 | trade 506, ticket 114 | trade 189, ticket 180 |
| dollar | `/holdings?tab=research` | 154 | 161 | 154 | 161 | 154 | 161 | 154 | 161 |  |  |
| dollar | `/holdings?tab=automate` | 91 | 91 | 91 | 91 | 91 | 91 | 91 | 91 |  |  |
| dollar | `/holdings?market=china-hk` | 109 | 125 | 109 | 125 | 109 | 125 | 109 | 125 |  |  |
| dollar | `/earn` | 154 | 160 | 154 | 160 | 154 | 160 | 154 | 160 |  |  |
| dollar | `/protect` | 176 | 175 | 176 | 175 | 176 | 175 | 176 | 175 |  |  |
| dollar | `/instructions` | 256 | 275 | 244 | 263 | 244 | 263 | 244 | 263 |  |  |
| dollar | `/instructions/new` | 164 | 151 | 164 | 151 | 164 | 151 | 164 | 151 |  |  |
| dollar | `/security` | 552 | 652 | 552 | 652 | 552 | 652 | 552 | 652 |  |  |
| dollar | `/your-data` | 384 | 473 | 384 | 473 | 384 | 473 | 384 | 473 |  |  |
| dollar | `/safeguards` | 138 | 154 | 138 | 154 | 138 | 154 | 138 | 154 |  |  |
| dollar | `/notifications` | 356 | 428 | 356 | 428 | 356 | 428 | 356 | 428 |  |  |
| dollar | `/activity` | 60 | 76 | 60 | 76 | 60 | 71 | 60 | 71 | activity_find 15 | activity_find 15 |
| dollar | `/passbook` | 368 | 384 | 368 | 384 | 373 | 389 | 373 | 389 |  |  |
| dollar | `/tax` | 115 | 148 | 115 | 148 | 115 | 148 | 115 | 148 |  |  |
| dollar | `/evidence` | 208 | 224 | 208 | 224 | 194 | 210 | 194 | 210 |  |  |
| dollar | `/ask` | 299 | 304 | 217 | 222 | 204 | 209 | 204 | 209 |  |  |
| dollar | `/more` | 80 | 96 | 80 | 96 | 80 | 96 | 80 | 96 |  |  |
| dollar | `/business` | 70 | 60 | 70 | 60 | 70 | 60 | 70 | 60 |  |  |
| dollar | `/business/services` | 99 | 109 | 99 | 109 | 99 | 109 | 99 | 109 |  |  |
| dollar | `/workspace` | 231 | 241 | 231 | 241 | 231 | 241 | 231 | 241 |  |  |
| dollar | `/settle` | 46 | 56 | 46 | 56 | 46 | 56 | 46 | 56 |  |  |
| dollar | `/vault` | 38 | 54 | 38 | 54 | 38 | 54 | 38 | 54 |  |  |
| dollar | `/about` | 70 | 86 | 70 | 86 | 70 | 86 | 70 | 86 |  |  |
| pound | `/` | 427 | 436 | 427 | 436 | 424 | 433 | 424 | 433 |  |  |
| pound | `/pay` | 353 | 364 | 353 | 364 | 342 | 353 | 342 | 353 |  |  |
| pound | `/save` | 129 | 145 | 129 | 145 | 129 | 145 | 129 | 145 |  |  |
| pound | `/save/auto/new?kind=goal` | 390 | 286 | 411 | 286 | 411 | 286 | 411 | 286 | composer 373 | composer 252 |
| pound | `/pay/repeat/new` | 225 | 138 | 246 | 138 | 246 | 138 | 246 | 138 | composer 207 | composer 103 |
| pound | `/holdings` | 123 | 134 | 123 | 134 | 123 | 134 | 123 | 134 |  |  |
| pound | `/holdings?tab=trade` | 79 | 92 | 79 | 92 | 79 | 92 | 79 | 92 |  |  |
| pound | `/holdings?tab=automate` | 91 | 90 | 91 | 90 | 91 | 90 | 91 | 90 |  |  |
| pound | `/earn` | 153 | 159 | 153 | 159 | 153 | 159 | 153 | 159 |  |  |
| pound | `/protect` | 176 | 187 | 176 | 175 | 176 | 175 | 176 | 175 |  |  |
| pound | `/security` | 562 | 644 | 562 | 646 | 562 | 652 | 562 | 652 |  |  |
| pound | `/activity` | 59 | 75 | 59 | 75 | 59 | 70 | 59 | 70 | activity_find 15 | activity_find 15 |
| pound | `/tax` | 115 | 148 | 115 | 148 | 115 | 148 | 115 | 148 |  |  |
| pound | `/more` | 80 | 96 | 80 | 96 | 80 | 96 | 80 | 96 |  |  |
| pound | `/business` | 70 | 60 | 70 | 60 | 70 | 60 | 70 | 60 |  |  |
| pound | `/instructions/new` | 164 | 151 | 164 | 151 | 164 | 151 | 164 | 151 |  |  |
| business.owner | `/` | 383 | 383 | 383 | 383 | 380 | 380 | 380 | 380 |  |  |
| business.owner | `/workspace` | 840 | 840 | 840 | 840 | 841 | 841 | 841 | 841 |  |  |
| business.owner | `/workspace/desk` | 830 | 830 | 830 | 830 | 830 | 830 | 830 | 830 |  |  |
| business.owner | `/business` | 108 | 108 | 108 | 108 | 108 | 108 | 108 | 108 |  |  |
| business.owner | `/business/services` | 238 | 242 | 238 | 242 | 238 | 242 | 238 | 242 |  |  |
| business.owner | `/activity` | 59 | 59 | 59 | 59 | 59 | 54 | 59 | 54 | activity_find 15 | activity_find 15 |
| business.owner | `/more` | 80 | 80 | 80 | 80 | 80 | 80 | 80 | 80 |  |  |
| business.owner | `/protect` | 229 | 229 | 229 | 229 | 229 | 229 | 229 | 229 |  |  |
| business.owner | `/pay` | 311 | 311 | 311 | 311 | 300 | 300 | 300 | 300 |  |  |
| business.owner | `/accounts` | 226 | 226 | 226 | 226 | 226 | 226 | 226 | 226 |  |  |
| business.owner | `/security` | 571 | 571 | 571 | 571 | 571 | 568 | 571 | 565 |  |  |
| business.owner | `/vault` | 416 | 357 | 416 | 357 | 411 | 352 | 411 | 352 | wallet_setup 361 | lead 92 |
| business.owner | `/notifications` | 316 | 307 | 316 | 307 | 316 | 307 | 316 | 307 |  |  |
| business.owner | `/settle` | 60 | 60 | 60 | 60 | 60 | 60 | 60 | 60 |  |  |
| signed-out | `/` | 90 | 90 | 90 | 90 | 90 | 90 | 90 | 90 |  |  |
| signed-out | `/judge` | 3202 | 3202 | 3202 | 3202 | 3202 | 3202 | 3202 | 3202 |  |  |
| signed-out | `/recover` | 30 | 30 | 30 | 30 | 30 | 30 | 30 | 30 |  |  |
| signed-out | `/reset-password` | 30 | 30 | 30 | 30 | 30 | 30 | 30 | 30 |  |  |
| signed-out | `/verify-email` | 33 | 33 | 33 | 33 | 33 | 33 | 33 | 33 |  |  |
| fresh | `/vault` | 394 | 333 | 394 | 333 | 389 | 328 | 389 | 328 | wallet_setup 339 | lead 60 |
| fresh | `/pay?from=wallet` | 288 | 312 | 288 | 312 | 277 | 301 | 277 | 301 |  |  |
| fresh | `/` | 435 | 440 | 435 | 440 | 432 | 437 | 432 | 437 |  |  |
| fresh | `/save` | 141 | 141 | 141 | 141 | 141 | 141 | 141 | 141 |  |  |
| fresh | `/protect` | 229 | 222 | 229 | 222 | 229 | 222 | 229 | 222 |  |  |
| fresh | `/holdings?tab=automate` | 84 | 108 | 84 | 108 | 84 | 108 | 84 | 108 |  |  |
| fresh | `/activity` | 59 | 59 | 59 | 59 | 59 | 54 | 59 | 54 | activity_find 15 | activity_find 15 |
| fresh | `/earn` | 153 | 153 | 153 | 153 | 153 | 153 | 153 | 153 |  |  |
| fresh | `/evidence` |  | 66 |  | 66 |  | 66 |  | 66 |  |  |
| fresh | `/holdings?tab=research` |  | 281 |  | 281 |  | 281 |  | 281 |  |  |
| fresh | `/business/services` |  | 242 |  | 242 |  | 242 |  | 242 |  |  |
| fresh | `/pay` |  | 382 |  | 382 |  | 371 |  | 371 |  |  |
