/**
 * Program IDL in camelCase format in order to be used in JS/TS.
 *
 * Note that this is only a type helper and is not the actual IDL. The original
 * IDL can be found at `target/idl/return_vault.json`.
 */
export type ReturnVault = {
  "address": "DwUL8TjXqhejWKg9x5Kt31CoNp41MAGu9YpPT3KNGWGz",
  "metadata": {
    "name": "returnVault",
    "version": "0.1.0",
    "spec": "0.1.0",
    "description": "Reusable container return reward vault"
  },
  "instructions": [
    {
      "name": "closeCampaign",
      "docs": [
        "캠페인을 최종 종료한다. 접수 중지 후 정산 유예 시간이 지나야 한다."
      ],
      "discriminator": [
        65,
        49,
        110,
        7,
        63,
        238,
        206,
        77
      ],
      "accounts": [
        {
          "name": "authority",
          "signer": true,
          "relations": [
            "campaign"
          ]
        },
        {
          "name": "campaign",
          "writable": true
        }
      ],
      "args": []
    },
    {
      "name": "closeReceipt",
      "docs": [
        "종료된 캠페인의 지급 기록을 닫고 계정 생성 비용을 돌려받는다 (선택 사항)."
      ],
      "discriminator": [
        126,
        254,
        244,
        203,
        124,
        164,
        134,
        89
      ],
      "accounts": [
        {
          "name": "settler",
          "writable": true,
          "signer": true,
          "relations": [
            "campaign"
          ]
        },
        {
          "name": "campaign",
          "relations": [
            "receipt"
          ]
        },
        {
          "name": "receipt",
          "writable": true
        }
      ],
      "args": []
    },
    {
      "name": "deposit",
      "docs": [
        "보상 예산을 볼트에 예치한다."
      ],
      "discriminator": [
        242,
        35,
        198,
        137,
        82,
        225,
        242,
        182
      ],
      "accounts": [
        {
          "name": "depositor",
          "signer": true
        },
        {
          "name": "campaign",
          "writable": true
        },
        {
          "name": "mint",
          "relations": [
            "campaign"
          ]
        },
        {
          "name": "vault",
          "writable": true,
          "relations": [
            "campaign"
          ]
        },
        {
          "name": "depositorTokenAccount",
          "writable": true
        },
        {
          "name": "tokenProgram"
        }
      ],
      "args": [
        {
          "name": "amount",
          "type": "u64"
        }
      ]
    },
    {
      "name": "initializeCampaign",
      "docs": [
        "캠페인과 토큰 볼트를 만든다. 품목별 단가는 이때 정하고, 이후에는 접수 중지 상태에서만 바꿀 수 있다."
      ],
      "discriminator": [
        169,
        88,
        7,
        6,
        9,
        165,
        65,
        132
      ],
      "accounts": [
        {
          "name": "authority",
          "writable": true,
          "signer": true
        },
        {
          "name": "mint"
        },
        {
          "name": "campaign",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  97,
                  109,
                  112,
                  97,
                  105,
                  103,
                  110
                ]
              },
              {
                "kind": "account",
                "path": "authority"
              },
              {
                "kind": "arg",
                "path": "campaignId"
              }
            ]
          }
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "campaign"
              }
            ]
          }
        },
        {
          "name": "tokenProgram"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "campaignId",
          "type": "u64"
        },
        {
          "name": "settler",
          "type": "pubkey"
        },
        {
          "name": "rates",
          "type": {
            "array": [
              "u64",
              8
            ]
          }
        },
        {
          "name": "settleGraceSecs",
          "type": "i64"
        }
      ]
    },
    {
      "name": "pauseIntake",
      "docs": [
        "신규 접수를 중지한다. 이미 수거한 건의 정산은 계속된다."
      ],
      "discriminator": [
        239,
        104,
        145,
        52,
        37,
        171,
        86,
        185
      ],
      "accounts": [
        {
          "name": "authority",
          "signer": true,
          "relations": [
            "campaign"
          ]
        },
        {
          "name": "campaign",
          "writable": true
        }
      ],
      "args": []
    },
    {
      "name": "registerDevice",
      "docs": [
        "반납기를 승인 목록에 올린다."
      ],
      "discriminator": [
        210,
        151,
        56,
        68,
        22,
        158,
        90,
        193
      ],
      "accounts": [
        {
          "name": "authority",
          "writable": true,
          "signer": true,
          "relations": [
            "campaign"
          ]
        },
        {
          "name": "campaign"
        },
        {
          "name": "device",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  100,
                  101,
                  118,
                  105,
                  99,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "campaign"
              },
              {
                "kind": "arg",
                "path": "deviceKey"
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "deviceKey",
          "type": "pubkey"
        },
        {
          "name": "payoutLimit",
          "type": "u64"
        }
      ]
    },
    {
      "name": "resumeIntake",
      "docs": [
        "접수를 다시 연다."
      ],
      "discriminator": [
        133,
        200,
        134,
        223,
        115,
        195,
        163,
        28
      ],
      "accounts": [
        {
          "name": "authority",
          "signer": true,
          "relations": [
            "campaign"
          ]
        },
        {
          "name": "campaign",
          "writable": true
        }
      ],
      "args": []
    },
    {
      "name": "setSettler",
      "docs": [
        "승인 서버 키를 교체한다."
      ],
      "discriminator": [
        18,
        138,
        23,
        84,
        226,
        204,
        94,
        86
      ],
      "accounts": [
        {
          "name": "authority",
          "signer": true,
          "relations": [
            "campaign"
          ]
        },
        {
          "name": "campaign",
          "writable": true
        }
      ],
      "args": [
        {
          "name": "newSettler",
          "type": "pubkey"
        }
      ]
    },
    {
      "name": "settleReturns",
      "docs": [
        "수거 확인된 반납 건을 정산한다. 품목별 단가 × 개수를 수령자에게 보낸다."
      ],
      "discriminator": [
        26,
        251,
        7,
        153,
        13,
        150,
        20,
        39
      ],
      "accounts": [
        {
          "name": "settler",
          "docs": [
            "승인 서버. Receipt 계정 생성 비용도 낸다."
          ],
          "writable": true,
          "signer": true,
          "relations": [
            "campaign"
          ]
        },
        {
          "name": "campaign",
          "writable": true,
          "relations": [
            "device"
          ]
        },
        {
          "name": "device",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  100,
                  101,
                  118,
                  105,
                  99,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "campaign"
              },
              {
                "kind": "account",
                "path": "device.deviceKey",
                "account": "device"
              }
            ]
          }
        },
        {
          "name": "mint",
          "relations": [
            "campaign"
          ]
        },
        {
          "name": "vault",
          "writable": true,
          "relations": [
            "campaign"
          ]
        },
        {
          "name": "recipient"
        },
        {
          "name": "recipientTokenAccount",
          "writable": true
        },
        {
          "name": "tokenProgram"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "items",
          "type": {
            "vec": {
              "defined": {
                "name": "returnItem"
              }
            }
          }
        },
        {
          "name": "expectedTotal",
          "type": "u64"
        }
      ]
    },
    {
      "name": "updateDevice",
      "docs": [
        "반납기의 활성 여부와 누적 지급 한도를 바꾼다."
      ],
      "discriminator": [
        30,
        154,
        166,
        184,
        200,
        216,
        194,
        74
      ],
      "accounts": [
        {
          "name": "authority",
          "signer": true,
          "relations": [
            "campaign"
          ]
        },
        {
          "name": "campaign",
          "relations": [
            "device"
          ]
        },
        {
          "name": "device",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  100,
                  101,
                  118,
                  105,
                  99,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "campaign"
              },
              {
                "kind": "account",
                "path": "device.deviceKey",
                "account": "device"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "active",
          "type": "bool"
        },
        {
          "name": "payoutLimit",
          "type": "u64"
        }
      ]
    },
    {
      "name": "updateRates",
      "docs": [
        "품목별 단가를 바꾼다. 접수를 중지한 상태에서만 가능하다."
      ],
      "discriminator": [
        45,
        225,
        52,
        38,
        45,
        87,
        195,
        96
      ],
      "accounts": [
        {
          "name": "authority",
          "signer": true,
          "relations": [
            "campaign"
          ]
        },
        {
          "name": "campaign",
          "writable": true
        }
      ],
      "args": [
        {
          "name": "rates",
          "type": {
            "array": [
              "u64",
              8
            ]
          }
        }
      ]
    },
    {
      "name": "withdrawRemainder",
      "docs": [
        "종료된 캠페인의 남은 예산을 회수한다."
      ],
      "discriminator": [
        181,
        52,
        73,
        77,
        95,
        203,
        97,
        198
      ],
      "accounts": [
        {
          "name": "authority",
          "signer": true,
          "relations": [
            "campaign"
          ]
        },
        {
          "name": "campaign"
        },
        {
          "name": "mint",
          "relations": [
            "campaign"
          ]
        },
        {
          "name": "vault",
          "writable": true,
          "relations": [
            "campaign"
          ]
        },
        {
          "name": "destination",
          "writable": true
        },
        {
          "name": "tokenProgram"
        }
      ],
      "args": [
        {
          "name": "amount",
          "type": "u64"
        }
      ]
    }
  ],
  "accounts": [
    {
      "name": "campaign",
      "discriminator": [
        50,
        40,
        49,
        11,
        157,
        220,
        229,
        192
      ]
    },
    {
      "name": "device",
      "discriminator": [
        153,
        248,
        23,
        39,
        83,
        45,
        68,
        128
      ]
    },
    {
      "name": "receipt",
      "discriminator": [
        39,
        154,
        73,
        106,
        80,
        102,
        145,
        153
      ]
    }
  ],
  "events": [
    {
      "name": "campaignInitialized",
      "discriminator": [
        22,
        192,
        125,
        123,
        243,
        139,
        58,
        7
      ]
    },
    {
      "name": "campaignStatusChanged",
      "discriminator": [
        29,
        231,
        184,
        247,
        102,
        189,
        130,
        98
      ]
    },
    {
      "name": "deposited",
      "discriminator": [
        111,
        141,
        26,
        45,
        161,
        35,
        100,
        57
      ]
    },
    {
      "name": "deviceUpdated",
      "discriminator": [
        19,
        61,
        200,
        102,
        163,
        178,
        2,
        158
      ]
    },
    {
      "name": "ratesUpdated",
      "discriminator": [
        226,
        199,
        10,
        214,
        35,
        195,
        215,
        40
      ]
    },
    {
      "name": "remainderWithdrawn",
      "discriminator": [
        21,
        84,
        231,
        214,
        105,
        25,
        241,
        43
      ]
    },
    {
      "name": "returnsSettled",
      "discriminator": [
        209,
        129,
        90,
        3,
        180,
        247,
        32,
        44
      ]
    }
  ],
  "errors": [
    {
      "code": 6000,
      "name": "unauthorized",
      "msg": "Signer is not the campaign authority"
    },
    {
      "code": 6001,
      "name": "unauthorizedSettler",
      "msg": "Signer is not the campaign settler"
    },
    {
      "code": 6002,
      "name": "noRates",
      "msg": "At least one item type must have a non-zero rate"
    },
    {
      "code": 6003,
      "name": "invalidGracePeriod",
      "msg": "Grace period must not be negative"
    },
    {
      "code": 6004,
      "name": "zeroAmount",
      "msg": "Amount must be greater than zero"
    },
    {
      "code": 6005,
      "name": "campaignClosed",
      "msg": "Campaign is closed"
    },
    {
      "code": 6006,
      "name": "invalidStatus",
      "msg": "Campaign is not accepting returns in its current status"
    },
    {
      "code": 6007,
      "name": "gracePeriodNotElapsed",
      "msg": "Settlement grace period has not elapsed yet"
    },
    {
      "code": 6008,
      "name": "deviceInactive",
      "msg": "Device is not active"
    },
    {
      "code": 6009,
      "name": "deviceLimitExceeded",
      "msg": "Device payout limit exceeded"
    },
    {
      "code": 6010,
      "name": "emptyBatch",
      "msg": "Settlement must contain at least one return"
    },
    {
      "code": 6011,
      "name": "batchTooLarge",
      "msg": "Too many returns in one settlement"
    },
    {
      "code": 6012,
      "name": "unsupportedItemType",
      "msg": "Item type is not supported by this campaign"
    },
    {
      "code": 6013,
      "name": "totalMismatch",
      "msg": "Computed total does not match the expected total"
    },
    {
      "code": 6014,
      "name": "insufficientVaultBalance",
      "msg": "Vault balance is not enough for this settlement"
    },
    {
      "code": 6015,
      "name": "receiptAccountMismatch",
      "msg": "Number of receipt accounts does not match the number of returns"
    },
    {
      "code": 6016,
      "name": "invalidReceiptAccount",
      "msg": "Receipt account does not match the return id"
    },
    {
      "code": 6017,
      "name": "returnAlreadySettled",
      "msg": "This return id has already been settled"
    },
    {
      "code": 6018,
      "name": "mathOverflow",
      "msg": "Math overflow"
    }
  ],
  "types": [
    {
      "name": "campaign",
      "docs": [
        "후원 예산과 보상 규칙. PDA = [\"campaign\", authority, campaign_id(u64 LE)]"
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "authority",
            "docs": [
              "캠페인 관리자(주최사·후원사). 기기 등록, 접수 중지, 종료, 잔액 회수 권한."
            ],
            "type": "pubkey"
          },
          {
            "name": "settler",
            "docs": [
              "승인 서버의 서명 키. 이 키로 서명한 정산 요청만 받는다."
            ],
            "type": "pubkey"
          },
          {
            "name": "mint",
            "docs": [
              "보상 토큰."
            ],
            "type": "pubkey"
          },
          {
            "name": "vault",
            "docs": [
              "보상 예산을 보관하는 토큰 계정. 소유자는 이 Campaign PDA다."
            ],
            "type": "pubkey"
          },
          {
            "name": "campaignId",
            "type": "u64"
          },
          {
            "name": "rates",
            "docs": [
              "품목별 1개당 보상액(토큰 최소 단위). 0이면 지원하지 않는 품목. 접수 중지 상태에서만 update_rates로 변경."
            ],
            "type": {
              "array": [
                "u64",
                8
              ]
            }
          },
          {
            "name": "status",
            "type": {
              "defined": {
                "name": "campaignStatus"
              }
            }
          },
          {
            "name": "settleGraceSecs",
            "docs": [
              "접수 중지 후 최종 종료까지 보장하는 정산 유예 시간(초)."
            ],
            "type": "i64"
          },
          {
            "name": "intakePausedAt",
            "docs": [
              "마지막으로 접수를 중지한 시각. Active 상태에서는 0."
            ],
            "type": "i64"
          },
          {
            "name": "totalDeposited",
            "docs": [
              "deposit 명령으로 들어온 누적 예치액."
            ],
            "type": "u64"
          },
          {
            "name": "totalPaid",
            "docs": [
              "누적 지급액."
            ],
            "type": "u64"
          },
          {
            "name": "returnsByType",
            "docs": [
              "품목별 누적 정산 건수."
            ],
            "type": {
              "array": [
                "u64",
                8
              ]
            }
          },
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "vaultBump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "campaignInitialized",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "campaign",
            "type": "pubkey"
          },
          {
            "name": "authority",
            "type": "pubkey"
          },
          {
            "name": "settler",
            "type": "pubkey"
          },
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "vault",
            "type": "pubkey"
          },
          {
            "name": "campaignId",
            "type": "u64"
          },
          {
            "name": "rates",
            "type": {
              "array": [
                "u64",
                8
              ]
            }
          }
        ]
      }
    },
    {
      "name": "campaignStatus",
      "type": {
        "kind": "enum",
        "variants": [
          {
            "name": "active"
          },
          {
            "name": "intakePaused"
          },
          {
            "name": "closed"
          }
        ]
      }
    },
    {
      "name": "campaignStatusChanged",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "campaign",
            "type": "pubkey"
          },
          {
            "name": "status",
            "type": {
              "defined": {
                "name": "campaignStatus"
              }
            }
          },
          {
            "name": "timestamp",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "deposited",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "campaign",
            "type": "pubkey"
          },
          {
            "name": "depositor",
            "type": "pubkey"
          },
          {
            "name": "amount",
            "type": "u64"
          },
          {
            "name": "vaultBalance",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "device",
      "docs": [
        "승인된 반납기. PDA = [\"device\", campaign, device_key]"
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "campaign",
            "type": "pubkey"
          },
          {
            "name": "deviceKey",
            "docs": [
              "기기 식별용 공개키. 볼트 출금 권한은 없다."
            ],
            "type": "pubkey"
          },
          {
            "name": "active",
            "type": "bool"
          },
          {
            "name": "payoutLimit",
            "docs": [
              "이 기기를 통해 지급할 수 있는 누적 한도."
            ],
            "type": "u64"
          },
          {
            "name": "totalPaid",
            "type": "u64"
          },
          {
            "name": "returnsByType",
            "type": {
              "array": [
                "u64",
                8
              ]
            }
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "deviceUpdated",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "campaign",
            "type": "pubkey"
          },
          {
            "name": "deviceKey",
            "type": "pubkey"
          },
          {
            "name": "active",
            "type": "bool"
          },
          {
            "name": "payoutLimit",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "ratesUpdated",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "campaign",
            "type": "pubkey"
          },
          {
            "name": "rates",
            "type": {
              "array": [
                "u64",
                8
              ]
            }
          },
          {
            "name": "timestamp",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "receipt",
      "docs": [
        "반납 1건의 지급 기록. PDA = [\"receipt\", device PDA, return_id]",
        "이 계정이 이미 있으면 같은 return_id는 다시 지급되지 않는다.",
        "",
        "조회용 오프셋(디스크리미네이터 8바이트 포함):",
        "campaign 8, device 40, recipient 72, return_id 104"
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "campaign",
            "type": "pubkey"
          },
          {
            "name": "device",
            "type": "pubkey"
          },
          {
            "name": "recipient",
            "type": "pubkey"
          },
          {
            "name": "returnId",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "evidenceHash",
            "docs": [
              "서버가 보관하는 증빙(사진·센서 기록)의 해시."
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "itemType",
            "type": "u8"
          },
          {
            "name": "amount",
            "type": "u64"
          },
          {
            "name": "settledAt",
            "type": "i64"
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "remainderWithdrawn",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "campaign",
            "type": "pubkey"
          },
          {
            "name": "destination",
            "type": "pubkey"
          },
          {
            "name": "amount",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "returnItem",
      "docs": [
        "정산 요청에 담기는 반납 1건."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "returnId",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "itemType",
            "type": "u8"
          },
          {
            "name": "evidenceHash",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          }
        ]
      }
    },
    {
      "name": "returnsSettled",
      "docs": [
        "정산 1회(한 트랜잭션)의 결과. 기기 화면과 방문객 앱이 이 이벤트로 지급 완료를 표시한다."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "campaign",
            "type": "pubkey"
          },
          {
            "name": "deviceKey",
            "type": "pubkey"
          },
          {
            "name": "recipient",
            "type": "pubkey"
          },
          {
            "name": "returnIds",
            "docs": [
              "이번 정산에 포함된 return_id 목록."
            ],
            "type": {
              "vec": {
                "array": [
                  "u8",
                  32
                ]
              }
            }
          },
          {
            "name": "counts",
            "docs": [
              "품목별 개수 (인덱스 = 품목 번호)."
            ],
            "type": {
              "array": [
                "u16",
                8
              ]
            }
          },
          {
            "name": "amounts",
            "docs": [
              "품목별 지급액 소계."
            ],
            "type": {
              "array": [
                "u64",
                8
              ]
            }
          },
          {
            "name": "totalAmount",
            "type": "u64"
          },
          {
            "name": "vaultBalance",
            "type": "u64"
          },
          {
            "name": "timestamp",
            "type": "i64"
          }
        ]
      }
    }
  ]
};
