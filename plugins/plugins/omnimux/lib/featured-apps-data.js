// Generated from @omnimux/client-shared; source-sha256: b51356b5ac82cd599898b2f8b3e87ae60442083d32d7950ea4de047c0164fe2f

// src/templates/featured-apps-data.js
var FEATURED_APPS_CARDS = Object.freeze([
  {
    "appId": "app-creatify-app-demo",
    "categoryKey": "apps-software",
    "categoryNameZh": "\u8F6F\u4EF6\u5E94\u7528",
    "titleZh": "\u624B\u673A\u4E0E\u7F51\u9875\u4EA4\u4E92\u5B9E\u673A\u6F14\u793A",
    "titleEn": "App Demo: Interactive UI Screen",
    "descZh": "\u9002\u7528\u4E8E SaaS \u754C\u9762\u7A7F\u5C4F\u3001\u624B\u673A App \u64CD\u4F5C\u6D41\u7A0B\u5B9E\u5F55\u4E0E\u8F6F\u4EF6\u51FA\u6D77\u63A8\u5E7F",
    "descEn": "High-conversion interactive screen demo for SaaS and mobile apps",
    "coverUrl": "https://files.omnimux.ai/templates/explore-v1/sha256/56/563bcc8673326ea1358efbc69e4fcfc549510d3c06cfe1eeeeb965007e573aa3.webp",
    "previewVideoUrl": "https://files.omnimux.ai/templates/explore-v1/sha256/7a/7adca79d2d106411accf915a79a1b4a40868533f41272864a0ed37cdf20730af.mp4",
    "manifest": {
      "schemaVersion": "1.0.0",
      "appId": "app-creatify-app-demo",
      "version": "1.0.0",
      "workflowBinding": {
        "workspaceId": "ws-app-creatify-app-demo",
        "workflowVersion": 1
      },
      "metadata": {
        "name": "\u624B\u673A\u4E0E\u7F51\u9875\u4EA4\u4E92\u5B9E\u673A\u6F14\u793A",
        "category": "video",
        "description": "\u9002\u7528\u4E8E SaaS \u754C\u9762\u7A7F\u5C4F\u3001\u624B\u673A App \u64CD\u4F5C\u6D41\u7A0B\u5B9E\u5F55\u4E0E\u8F6F\u4EF6\u51FA\u6D77\u63A8\u5E7F",
        "icon": "video",
        "tags": [
          "creatify",
          "apps-software",
          "e-commerce",
          "viral-video"
        ],
        "author": "OmniMux Official"
      },
      "formSchema": {
        "type": "object",
        "properties": {
          "product_image": {
            "type": "string",
            "title": "\u5546\u54C1\u4E3B\u56FE / \u767D\u5E95\u56FE",
            "placeholder": "\u7C98\u8D34\u5546\u54C1\u94FE\u63A5\uFF0C\u6216\u4ECE\u5546\u54C1\u5E93\u9009\u62E9",
            "description": "\u7C98\u8D34\u5546\u54C1\u94FE\u63A5\u3001\u4ECE\u5546\u54C1\u5E93\u9009\u62E9\u6216\u672C\u5730\u4E0A\u4F20",
            "widget": "product-link",
            "default": "https://files.omnimux.ai/templates/explore-v1/sha256/56/563bcc8673326ea1358efbc69e4fcfc549510d3c06cfe1eeeeb965007e573aa3.webp"
          },
          "copywriting": {
            "type": "string",
            "title": "\u6838\u5FC3\u5356\u70B9\u4E0E\u65C1\u767D\u5206\u955C",
            "description": "\u586B\u5165 1~3 \u53E5\u6838\u5FC3\u5546\u54C1\u5356\u70B9\uFF0CAI \u5C06\u81EA\u52A8\u878D\u5408\u81F3\u7206\u6B3E\u5206\u955C\u8282\u594F",
            "widget": "textarea",
            "default": "Place your laptop screenshot into this engaging UGC video where a friendly young woman sits in a cozy home working space and presents your digital product on her laptop. Horizontal laptop screenshot/ image works the best."
          },
          "aspect_ratio": {
            "type": "string",
            "title": "\u89C6\u9891\u6210\u7247\u6BD4\u4F8B",
            "description": "\u9009\u62E9\u9002\u7528\u7684\u5E73\u53F0\u64AD\u653E\u6BD4\u4F8B",
            "widget": "ratio-cards",
            "default": "9:16",
            "options": [
              {
                "label": "9:16 \u7AD6\u5C4F (TikTok / Shorts)",
                "value": "9:16"
              },
              {
                "label": "16:9 \u6A2A\u5C4F (YouTube / \u5B98\u7F51)",
                "value": "16:9"
              },
              {
                "label": "1:1 \u65B9\u5C4F (Instagram / \u63A8\u5E7F)",
                "value": "1:1"
              }
            ]
          }
        },
        "required": [
          "product_image",
          "copywriting"
        ],
        "additionalProperties": false
      },
      "fieldMappings": {
        "product_image": {
          "nodeId": "node-slot-product-image",
          "targetField": "mediaUrl",
          "mappingType": "media",
          "widget": "product-link",
          "required": true,
          "defaultValue": "https://files.omnimux.ai/templates/explore-v1/sha256/56/563bcc8673326ea1358efbc69e4fcfc549510d3c06cfe1eeeeb965007e573aa3.webp"
        },
        "copywriting": {
          "nodeId": "node-slot-copywriting",
          "targetField": "content",
          "mappingType": "text",
          "widget": "textarea",
          "required": true,
          "defaultValue": "Place your laptop screenshot into this engaging UGC video where a friendly young woman sits in a cozy home working space and presents your digital product on her laptop. Horizontal laptop screenshot/ image works the best."
        },
        "aspect_ratio": {
          "nodeId": "node-video-generation-core",
          "targetField": "params.aspectRatio",
          "mappingType": "param",
          "widget": "ratio-cards",
          "required": false,
          "defaultValue": "9:16"
        }
      },
      "showcase": {
        "mode": "carousel",
        "items": [
          {
            "id": "showcase-app-creatify-app-demo-01",
            "title": "\u7206\u6B3E\u6210\u7247\u6548\u679C\u6F14\u793A",
            "mediaType": "video",
            "mediaUrl": "https://files.omnimux.ai/templates/explore-v1/sha256/7a/7adca79d2d106411accf915a79a1b4a40868533f41272864a0ed37cdf20730af.mp4",
            "posterUrl": "https://files.omnimux.ai/templates/explore-v1/sha256/56/563bcc8673326ea1358efbc69e4fcfc549510d3c06cfe1eeeeb965007e573aa3.webp"
          }
        ]
      }
    }
  },
  {
    "appId": "app-creatify-chasing-product",
    "categoryKey": "hook-intro",
    "categoryNameZh": "\u9EC4\u91D1\u5F00\u573A",
    "titleZh": "\u5DE8\u578B\u5546\u54C1\u649E\u5C4F\u4E0E\u8352\u8BDE\u8FFD\u9010",
    "titleEn": "Chasing The Product: Impact Hook",
    "descZh": "\u4E13\u6CBB\u524D3\u79D2\u6ED1\u8D70\uFF1A\u5DE8\u578B\u5546\u54C1\u649E\u5C4F\u3001\u8DEF\u4EBA\u60CA\u547C\u8FFD\u9010\u4E0E\u620F\u5267\u6027\u53CD\u5DEE",
    "descEn": "Stop scrolling in 3 seconds: Giant product drop and chase drama",
    "coverUrl": "https://files.omnimux.ai/templates/explore-v1/sha256/c3/c39a91e4064def62675ea3cb9c253e67c2919b5886d373199a879c63a383af12.webp",
    "previewVideoUrl": "https://files.omnimux.ai/templates/explore-v1/sha256/ea/ea3fb5d23819086a2ffa88c598bf3728044cde636622a4340787ee10e280a2fd.mp4",
    "manifest": {
      "schemaVersion": "1.0.0",
      "appId": "app-creatify-chasing-product",
      "version": "1.0.0",
      "workflowBinding": {
        "workspaceId": "ws-app-creatify-chasing-product",
        "workflowVersion": 1
      },
      "metadata": {
        "name": "\u5DE8\u578B\u5546\u54C1\u649E\u5C4F\u4E0E\u8352\u8BDE\u8FFD\u9010",
        "category": "video",
        "description": "\u4E13\u6CBB\u524D3\u79D2\u6ED1\u8D70\uFF1A\u5DE8\u578B\u5546\u54C1\u649E\u5C4F\u3001\u8DEF\u4EBA\u60CA\u547C\u8FFD\u9010\u4E0E\u620F\u5267\u6027\u53CD\u5DEE",
        "icon": "video",
        "tags": [
          "creatify",
          "hook-intro",
          "e-commerce",
          "viral-video"
        ],
        "author": "OmniMux Official"
      },
      "formSchema": {
        "type": "object",
        "properties": {
          "product_image": {
            "type": "string",
            "title": "\u5546\u54C1\u4E3B\u56FE / \u767D\u5E95\u56FE",
            "placeholder": "\u7C98\u8D34\u5546\u54C1\u94FE\u63A5\uFF0C\u6216\u4ECE\u5546\u54C1\u5E93\u9009\u62E9",
            "description": "\u7C98\u8D34\u5546\u54C1\u94FE\u63A5\u3001\u4ECE\u5546\u54C1\u5E93\u9009\u62E9\u6216\u672C\u5730\u4E0A\u4F20",
            "widget": "product-link",
            "default": "https://files.omnimux.ai/templates/explore-v1/sha256/c3/c39a91e4064def62675ea3cb9c253e67c2919b5886d373199a879c63a383af12.webp"
          },
          "copywriting": {
            "type": "string",
            "title": "\u6838\u5FC3\u5356\u70B9\u4E0E\u65C1\u767D\u5206\u955C",
            "description": "\u586B\u5165 1~3 \u53E5\u6838\u5FC3\u5546\u54C1\u5356\u70B9\uFF0CAI \u5C06\u81EA\u52A8\u878D\u5408\u81F3\u7206\u6B3E\u5206\u955C\u8282\u594F",
            "widget": "textarea",
            "default": "Showcase your product being desperately chased by a group of adult with intense craving energy. This creates a powerful \u201Ceveryone wants this\u201D vibe that instantly triggers desire and FOMO. Perfect for most handheld products."
          },
          "aspect_ratio": {
            "type": "string",
            "title": "\u89C6\u9891\u6210\u7247\u6BD4\u4F8B",
            "description": "\u9009\u62E9\u9002\u7528\u7684\u5E73\u53F0\u64AD\u653E\u6BD4\u4F8B",
            "widget": "ratio-cards",
            "default": "9:16",
            "options": [
              {
                "label": "9:16 \u7AD6\u5C4F (TikTok / Shorts)",
                "value": "9:16"
              },
              {
                "label": "16:9 \u6A2A\u5C4F (YouTube / \u5B98\u7F51)",
                "value": "16:9"
              },
              {
                "label": "1:1 \u65B9\u5C4F (Instagram / \u63A8\u5E7F)",
                "value": "1:1"
              }
            ]
          }
        },
        "required": [
          "product_image",
          "copywriting"
        ],
        "additionalProperties": false
      },
      "fieldMappings": {
        "product_image": {
          "nodeId": "node-slot-product-image",
          "targetField": "mediaUrl",
          "mappingType": "media",
          "widget": "product-link",
          "required": true,
          "defaultValue": "https://files.omnimux.ai/templates/explore-v1/sha256/c3/c39a91e4064def62675ea3cb9c253e67c2919b5886d373199a879c63a383af12.webp"
        },
        "copywriting": {
          "nodeId": "node-slot-copywriting",
          "targetField": "content",
          "mappingType": "text",
          "widget": "textarea",
          "required": true,
          "defaultValue": "Showcase your product being desperately chased by a group of adult with intense craving energy. This creates a powerful \u201Ceveryone wants this\u201D vibe that instantly triggers desire and FOMO. Perfect for most handheld products."
        },
        "aspect_ratio": {
          "nodeId": "node-video-generation-core",
          "targetField": "params.aspectRatio",
          "mappingType": "param",
          "widget": "ratio-cards",
          "required": false,
          "defaultValue": "9:16"
        }
      },
      "showcase": {
        "mode": "carousel",
        "items": [
          {
            "id": "showcase-app-creatify-chasing-product-01",
            "title": "\u7206\u6B3E\u6210\u7247\u6548\u679C\u6F14\u793A",
            "mediaType": "video",
            "mediaUrl": "https://files.omnimux.ai/templates/explore-v1/sha256/ea/ea3fb5d23819086a2ffa88c598bf3728044cde636622a4340787ee10e280a2fd.mp4",
            "posterUrl": "https://files.omnimux.ai/templates/explore-v1/sha256/c3/c39a91e4064def62675ea3cb9c253e67c2919b5886d373199a879c63a383af12.webp"
          }
        ]
      }
    }
  },
  {
    "appId": "app-creatify-ugc-selfie",
    "categoryKey": "ugc-review",
    "categoryNameZh": "\u771F\u5B9E\u79CD\u8349",
    "titleZh": "\u6D77\u5916\u8FBE\u4EBA\u81EA\u62CD\u7B2C\u4E00\u89C6\u89D2\u53E3\u64AD\u8BC4\u6D4B",
    "titleEn": "UGC Selfie: Authentic Product Review",
    "descZh": "\u964D\u4F4E\u4E70\u5BB6\u9632\u5907\u5FC3\uFF1A\u6D77\u5916\u771F\u5B9E\u8FBE\u4EBA\u81EA\u62CD\u53E3\u64AD\u3001\u624B\u6301\u5C55\u793A\u4E0E\u75DB\u70B9\u5B9E\u6D4B\u5410\u69FD",
    "descEn": "Authentic first-person selfie review to boost trust and sales",
    "coverUrl": "https://files.omnimux.ai/templates/explore-v1/sha256/3e/3ef5c3bcbc67c5d9b2262ba49541b7d665234367131d3b605423c3e89888b8bb.webp",
    "previewVideoUrl": "https://files.omnimux.ai/templates/explore-v1/sha256/24/24643db0f5a5527af731d822d4f8acb864b6316673eeb527f47bc45ce719b22e.mp4",
    "manifest": {
      "schemaVersion": "1.0.0",
      "appId": "app-creatify-ugc-selfie",
      "version": "1.0.0",
      "workflowBinding": {
        "workspaceId": "ws-app-creatify-ugc-selfie",
        "workflowVersion": 1
      },
      "metadata": {
        "name": "\u6D77\u5916\u8FBE\u4EBA\u81EA\u62CD\u7B2C\u4E00\u89C6\u89D2\u53E3\u64AD\u8BC4\u6D4B",
        "category": "video",
        "description": "\u964D\u4F4E\u4E70\u5BB6\u9632\u5907\u5FC3\uFF1A\u6D77\u5916\u771F\u5B9E\u8FBE\u4EBA\u81EA\u62CD\u53E3\u64AD\u3001\u624B\u6301\u5C55\u793A\u4E0E\u75DB\u70B9\u5B9E\u6D4B\u5410\u69FD",
        "icon": "video",
        "tags": [
          "creatify",
          "ugc-review",
          "e-commerce",
          "viral-video"
        ],
        "author": "OmniMux Official"
      },
      "formSchema": {
        "type": "object",
        "properties": {
          "product_image": {
            "type": "string",
            "title": "\u5546\u54C1\u4E3B\u56FE / \u767D\u5E95\u56FE",
            "placeholder": "\u7C98\u8D34\u5546\u54C1\u94FE\u63A5\uFF0C\u6216\u4ECE\u5546\u54C1\u5E93\u9009\u62E9",
            "description": "\u7C98\u8D34\u5546\u54C1\u94FE\u63A5\u3001\u4ECE\u5546\u54C1\u5E93\u9009\u62E9\u6216\u672C\u5730\u4E0A\u4F20",
            "widget": "product-link",
            "default": "https://files.omnimux.ai/templates/explore-v1/sha256/3e/3ef5c3bcbc67c5d9b2262ba49541b7d665234367131d3b605423c3e89888b8bb.webp"
          },
          "copywriting": {
            "type": "string",
            "title": "\u6838\u5FC3\u5356\u70B9\u4E0E\u65C1\u767D\u5206\u955C",
            "description": "\u586B\u5165 1~3 \u53E5\u6838\u5FC3\u5546\u54C1\u5356\u70B9\uFF0CAI \u5C06\u81EA\u52A8\u878D\u5408\u81F3\u7206\u6B3E\u5206\u955C\u8282\u594F",
            "widget": "textarea",
            "default": "A 20s video with casual, authentic UGC yapping style\u2014friendly, natural, and relatable. Alternating front-facing selfie clips with product close-ups. Simply input info to try it out."
          },
          "aspect_ratio": {
            "type": "string",
            "title": "\u89C6\u9891\u6210\u7247\u6BD4\u4F8B",
            "description": "\u9009\u62E9\u9002\u7528\u7684\u5E73\u53F0\u64AD\u653E\u6BD4\u4F8B",
            "widget": "ratio-cards",
            "default": "9:16",
            "options": [
              {
                "label": "9:16 \u7AD6\u5C4F (TikTok / Shorts)",
                "value": "9:16"
              },
              {
                "label": "16:9 \u6A2A\u5C4F (YouTube / \u5B98\u7F51)",
                "value": "16:9"
              },
              {
                "label": "1:1 \u65B9\u5C4F (Instagram / \u63A8\u5E7F)",
                "value": "1:1"
              }
            ]
          }
        },
        "required": [
          "product_image",
          "copywriting"
        ],
        "additionalProperties": false
      },
      "fieldMappings": {
        "product_image": {
          "nodeId": "node-slot-product-image",
          "targetField": "mediaUrl",
          "mappingType": "media",
          "widget": "product-link",
          "required": true,
          "defaultValue": "https://files.omnimux.ai/templates/explore-v1/sha256/3e/3ef5c3bcbc67c5d9b2262ba49541b7d665234367131d3b605423c3e89888b8bb.webp"
        },
        "copywriting": {
          "nodeId": "node-slot-copywriting",
          "targetField": "content",
          "mappingType": "text",
          "widget": "textarea",
          "required": true,
          "defaultValue": "A 20s video with casual, authentic UGC yapping style\u2014friendly, natural, and relatable. Alternating front-facing selfie clips with product close-ups. Simply input info to try it out."
        },
        "aspect_ratio": {
          "nodeId": "node-video-generation-core",
          "targetField": "params.aspectRatio",
          "mappingType": "param",
          "widget": "ratio-cards",
          "required": false,
          "defaultValue": "9:16"
        }
      },
      "showcase": {
        "mode": "carousel",
        "items": [
          {
            "id": "showcase-app-creatify-ugc-selfie-01",
            "title": "\u7206\u6B3E\u6210\u7247\u6548\u679C\u6F14\u793A",
            "mediaType": "video",
            "mediaUrl": "https://files.omnimux.ai/templates/explore-v1/sha256/24/24643db0f5a5527af731d822d4f8acb864b6316673eeb527f47bc45ce719b22e.mp4",
            "posterUrl": "https://files.omnimux.ai/templates/explore-v1/sha256/3e/3ef5c3bcbc67c5d9b2262ba49541b7d665234367131d3b605423c3e89888b8bb.webp"
          }
        ]
      }
    }
  },
  {
    "appId": "app-creatify-3d-cute-vfx",
    "categoryKey": "cinematic-vfx",
    "categoryNameZh": "\u89C6\u6548\u5927\u7247",
    "titleZh": "3D \u89C6\u6548\u7C92\u5B50\u4E0E\u52A8\u6001\u7834\u5C4F\u5927\u7247",
    "titleEn": "3D VFX: Dynamic Particle Impact",
    "descZh": "\u8425\u9020\u9AD8\u7AEF\u7535\u5F71\u8D28\u611F\uFF1A3D \u5149\u5F71\u7C92\u5B50\u73AF\u7ED5\u3001\u8D85\u73B0\u5B9E\u60AC\u6D6E\u4E0E\u7834\u5C4F\u52A8\u6548",
    "descEn": "Cinematic 3D particle impact and floating product commercial",
    "coverUrl": "https://files.omnimux.ai/templates/explore-v1/sha256/ec/ec701a956f0be2d24dc4482ea815bed9129d15e26092f58961eed67232e84388.webp",
    "previewVideoUrl": "https://files.omnimux.ai/templates/explore-v1/sha256/3b/3be607ed9780c9f5fd32d2d3fe8ec53bf91f48daa0e774c6d3162790b6cf044a.mp4",
    "manifest": {
      "schemaVersion": "1.0.0",
      "appId": "app-creatify-3d-cute-vfx",
      "version": "1.0.0",
      "workflowBinding": {
        "workspaceId": "ws-app-creatify-3d-cute-vfx",
        "workflowVersion": 1
      },
      "metadata": {
        "name": "3D \u89C6\u6548\u7C92\u5B50\u4E0E\u52A8\u6001\u7834\u5C4F\u5927\u7247",
        "category": "video",
        "description": "\u8425\u9020\u9AD8\u7AEF\u7535\u5F71\u8D28\u611F\uFF1A3D \u5149\u5F71\u7C92\u5B50\u73AF\u7ED5\u3001\u8D85\u73B0\u5B9E\u60AC\u6D6E\u4E0E\u7834\u5C4F\u52A8\u6548",
        "icon": "video",
        "tags": [
          "creatify",
          "cinematic-vfx",
          "e-commerce",
          "viral-video"
        ],
        "author": "OmniMux Official"
      },
      "formSchema": {
        "type": "object",
        "properties": {
          "product_image": {
            "type": "string",
            "title": "\u5546\u54C1\u4E3B\u56FE / \u767D\u5E95\u56FE",
            "placeholder": "\u7C98\u8D34\u5546\u54C1\u94FE\u63A5\uFF0C\u6216\u4ECE\u5546\u54C1\u5E93\u9009\u62E9",
            "description": "\u7C98\u8D34\u5546\u54C1\u94FE\u63A5\u3001\u4ECE\u5546\u54C1\u5E93\u9009\u62E9\u6216\u672C\u5730\u4E0A\u4F20",
            "widget": "product-link",
            "default": "https://files.omnimux.ai/templates/explore-v1/sha256/ec/ec701a956f0be2d24dc4482ea815bed9129d15e26092f58961eed67232e84388.webp"
          },
          "copywriting": {
            "type": "string",
            "title": "\u6838\u5FC3\u5356\u70B9\u4E0E\u65C1\u767D\u5206\u955C",
            "description": "\u586B\u5165 1~3 \u53E5\u6838\u5FC3\u5546\u54C1\u5356\u70B9\uFF0CAI \u5C06\u81EA\u52A8\u878D\u5408\u81F3\u7206\u6B3E\u5206\u955C\u8282\u594F",
            "widget": "textarea",
            "default": "Bring your porduct to life with movie-quality 3D characters facing relatable daily struggles. Easily fit your product or app into the storyline as the ultimate hero, creating an emotional connection with your audience through heartwarming animation."
          },
          "aspect_ratio": {
            "type": "string",
            "title": "\u89C6\u9891\u6210\u7247\u6BD4\u4F8B",
            "description": "\u9009\u62E9\u9002\u7528\u7684\u5E73\u53F0\u64AD\u653E\u6BD4\u4F8B",
            "widget": "ratio-cards",
            "default": "9:16",
            "options": [
              {
                "label": "9:16 \u7AD6\u5C4F (TikTok / Shorts)",
                "value": "9:16"
              },
              {
                "label": "16:9 \u6A2A\u5C4F (YouTube / \u5B98\u7F51)",
                "value": "16:9"
              },
              {
                "label": "1:1 \u65B9\u5C4F (Instagram / \u63A8\u5E7F)",
                "value": "1:1"
              }
            ]
          }
        },
        "required": [
          "product_image",
          "copywriting"
        ],
        "additionalProperties": false
      },
      "fieldMappings": {
        "product_image": {
          "nodeId": "node-slot-product-image",
          "targetField": "mediaUrl",
          "mappingType": "media",
          "widget": "product-link",
          "required": true,
          "defaultValue": "https://files.omnimux.ai/templates/explore-v1/sha256/ec/ec701a956f0be2d24dc4482ea815bed9129d15e26092f58961eed67232e84388.webp"
        },
        "copywriting": {
          "nodeId": "node-slot-copywriting",
          "targetField": "content",
          "mappingType": "text",
          "widget": "textarea",
          "required": true,
          "defaultValue": "Bring your porduct to life with movie-quality 3D characters facing relatable daily struggles. Easily fit your product or app into the storyline as the ultimate hero, creating an emotional connection with your audience through heartwarming animation."
        },
        "aspect_ratio": {
          "nodeId": "node-video-generation-core",
          "targetField": "params.aspectRatio",
          "mappingType": "param",
          "widget": "ratio-cards",
          "required": false,
          "defaultValue": "9:16"
        }
      },
      "showcase": {
        "mode": "carousel",
        "items": [
          {
            "id": "showcase-app-creatify-3d-cute-vfx-01",
            "title": "\u7206\u6B3E\u6210\u7247\u6548\u679C\u6F14\u793A",
            "mediaType": "video",
            "mediaUrl": "https://files.omnimux.ai/templates/explore-v1/sha256/3b/3be607ed9780c9f5fd32d2d3fe8ec53bf91f48daa0e774c6d3162790b6cf044a.mp4",
            "posterUrl": "https://files.omnimux.ai/templates/explore-v1/sha256/ec/ec701a956f0be2d24dc4482ea815bed9129d15e26092f58961eed67232e84388.webp"
          }
        ]
      }
    }
  },
  {
    "appId": "app-creatify-apparel-tryon",
    "categoryKey": "fashion-try-on",
    "categoryNameZh": "\u6A21\u7279\u8BD5\u7A7F",
    "titleZh": "\u6A21\u7279\u52A8\u6001\u8D70\u79C0\u7A7F\u642D\u4E0E\u573A\u666F\u53D8\u88C5",
    "titleEn": "Fashion Apparel: Runway Try-On",
    "descZh": "\u4E13\u653B\u670D\u9970\u978B\u5305\u8F6C\u5316\uFF1A\u6A21\u7279\u8857\u5934\u8D70\u79C0\u3001\u591A\u573A\u666F\u65E0\u7F1D\u6362\u88C5\u4E0E\u9762\u6599\u5FAE\u8DDD\u8D28\u611F",
    "descEn": "Dynamic runway fashion try-on with scene transitions",
    "coverUrl": "https://files.omnimux.ai/templates/explore-v1/sha256/36/36e32bd4d7f9f7ce8a1455729178967c2effce57a4df7c3cc4774beb441416fc.webp",
    "previewVideoUrl": "https://files.omnimux.ai/templates/explore-v1/sha256/f5/f5c2aff3e8f62c8a696d3ee3444b92368d62287eb0c3b84bd43eb6b14c34b7fb.mp4",
    "manifest": {
      "schemaVersion": "1.0.0",
      "appId": "app-creatify-apparel-tryon",
      "version": "1.0.0",
      "workflowBinding": {
        "workspaceId": "ws-app-creatify-apparel-tryon",
        "workflowVersion": 1
      },
      "metadata": {
        "name": "\u6A21\u7279\u52A8\u6001\u8D70\u79C0\u7A7F\u642D\u4E0E\u573A\u666F\u53D8\u88C5",
        "category": "video",
        "description": "\u4E13\u653B\u670D\u9970\u978B\u5305\u8F6C\u5316\uFF1A\u6A21\u7279\u8857\u5934\u8D70\u79C0\u3001\u591A\u573A\u666F\u65E0\u7F1D\u6362\u88C5\u4E0E\u9762\u6599\u5FAE\u8DDD\u8D28\u611F",
        "icon": "video",
        "tags": [
          "creatify",
          "fashion-try-on",
          "e-commerce",
          "viral-video"
        ],
        "author": "OmniMux Official"
      },
      "formSchema": {
        "type": "object",
        "properties": {
          "product_image": {
            "type": "string",
            "title": "\u5546\u54C1\u4E3B\u56FE / \u767D\u5E95\u56FE",
            "placeholder": "\u7C98\u8D34\u5546\u54C1\u94FE\u63A5\uFF0C\u6216\u4ECE\u5546\u54C1\u5E93\u9009\u62E9",
            "description": "\u7C98\u8D34\u5546\u54C1\u94FE\u63A5\u3001\u4ECE\u5546\u54C1\u5E93\u9009\u62E9\u6216\u672C\u5730\u4E0A\u4F20",
            "widget": "product-link",
            "default": "https://files.omnimux.ai/templates/explore-v1/sha256/36/36e32bd4d7f9f7ce8a1455729178967c2effce57a4df7c3cc4774beb441416fc.webp"
          },
          "copywriting": {
            "type": "string",
            "title": "\u6838\u5FC3\u5356\u70B9\u4E0E\u65C1\u767D\u5206\u955C",
            "description": "\u586B\u5165 1~3 \u53E5\u6838\u5FC3\u5546\u54C1\u5356\u70B9\uFF0CAI \u5C06\u81EA\u52A8\u878D\u5408\u81F3\u7206\u6B3E\u5206\u955C\u8282\u594F",
            "widget": "textarea",
            "default": "Multiple angle and scene photos of clothing models. Upload your product to experience it."
          },
          "aspect_ratio": {
            "type": "string",
            "title": "\u89C6\u9891\u6210\u7247\u6BD4\u4F8B",
            "description": "\u9009\u62E9\u9002\u7528\u7684\u5E73\u53F0\u64AD\u653E\u6BD4\u4F8B",
            "widget": "ratio-cards",
            "default": "9:16",
            "options": [
              {
                "label": "9:16 \u7AD6\u5C4F (TikTok / Shorts)",
                "value": "9:16"
              },
              {
                "label": "16:9 \u6A2A\u5C4F (YouTube / \u5B98\u7F51)",
                "value": "16:9"
              },
              {
                "label": "1:1 \u65B9\u5C4F (Instagram / \u63A8\u5E7F)",
                "value": "1:1"
              }
            ]
          }
        },
        "required": [
          "product_image",
          "copywriting"
        ],
        "additionalProperties": false
      },
      "fieldMappings": {
        "product_image": {
          "nodeId": "node-slot-product-image",
          "targetField": "mediaUrl",
          "mappingType": "media",
          "widget": "product-link",
          "required": true,
          "defaultValue": "https://files.omnimux.ai/templates/explore-v1/sha256/36/36e32bd4d7f9f7ce8a1455729178967c2effce57a4df7c3cc4774beb441416fc.webp"
        },
        "copywriting": {
          "nodeId": "node-slot-copywriting",
          "targetField": "content",
          "mappingType": "text",
          "widget": "textarea",
          "required": true,
          "defaultValue": "Multiple angle and scene photos of clothing models. Upload your product to experience it."
        },
        "aspect_ratio": {
          "nodeId": "node-video-generation-core",
          "targetField": "params.aspectRatio",
          "mappingType": "param",
          "widget": "ratio-cards",
          "required": false,
          "defaultValue": "9:16"
        }
      },
      "showcase": {
        "mode": "carousel",
        "items": [
          {
            "id": "showcase-app-creatify-apparel-tryon-01",
            "title": "\u7206\u6B3E\u6210\u7247\u6548\u679C\u6F14\u793A",
            "mediaType": "video",
            "mediaUrl": "https://files.omnimux.ai/templates/explore-v1/sha256/f5/f5c2aff3e8f62c8a696d3ee3444b92368d62287eb0c3b84bd43eb6b14c34b7fb.mp4",
            "posterUrl": "https://files.omnimux.ai/templates/explore-v1/sha256/36/36e32bd4d7f9f7ce8a1455729178967c2effce57a4df7c3cc4774beb441416fc.webp"
          }
        ]
      }
    }
  },
  {
    "appId": "app-creatify-product-spotlight",
    "categoryKey": "industry-packs",
    "categoryNameZh": "\u884C\u4E1A\u7CBE\u9009",
    "titleZh": "15\u79D2\u7126\u70B9\u5546\u4E1A\u5927\u4FC3\u5E26\u8D27\u5E7F\u544A",
    "titleEn": "15s Product Spotlight: Commercial Ad",
    "descZh": "\u7535\u5546\u5927\u4FC3\u7206\u6B3E\u6807\u914D\uFF1A\u5F3A\u8282\u594F\u591A\u955C\u5934\u5206\u955C\u3001\u6838\u5FC3\u5356\u70B9\u8FDE\u7EED\u8F70\u70B8\u4E0E\u9AD8\u5149\u7279\u5199",
    "descEn": "15-second high-energy product spotlight and promo ad",
    "coverUrl": "https://files.omnimux.ai/templates/explore-v1/sha256/de/de868d4d2bbfc79b25fed342cb58ff096fe38b05cb9ec0f3d5a0e628586414e0.webp",
    "previewVideoUrl": "https://files.omnimux.ai/templates/explore-v1/sha256/85/8520202af50b49c3fa7c9e3aadb22bc0a631a7bc22556247b99d1e439f51ef1c.mp4",
    "manifest": {
      "schemaVersion": "1.0.0",
      "appId": "app-creatify-product-spotlight",
      "version": "1.0.0",
      "workflowBinding": {
        "workspaceId": "ws-app-creatify-product-spotlight",
        "workflowVersion": 1
      },
      "metadata": {
        "name": "15\u79D2\u7126\u70B9\u5546\u4E1A\u5927\u4FC3\u5E26\u8D27\u5E7F\u544A",
        "category": "video",
        "description": "\u7535\u5546\u5927\u4FC3\u7206\u6B3E\u6807\u914D\uFF1A\u5F3A\u8282\u594F\u591A\u955C\u5934\u5206\u955C\u3001\u6838\u5FC3\u5356\u70B9\u8FDE\u7EED\u8F70\u70B8\u4E0E\u9AD8\u5149\u7279\u5199",
        "icon": "video",
        "tags": [
          "creatify",
          "industry-packs",
          "e-commerce",
          "viral-video"
        ],
        "author": "OmniMux Official"
      },
      "formSchema": {
        "type": "object",
        "properties": {
          "product_image": {
            "type": "string",
            "title": "\u5546\u54C1\u4E3B\u56FE / \u767D\u5E95\u56FE",
            "placeholder": "\u7C98\u8D34\u5546\u54C1\u94FE\u63A5\uFF0C\u6216\u4ECE\u5546\u54C1\u5E93\u9009\u62E9",
            "description": "\u7C98\u8D34\u5546\u54C1\u94FE\u63A5\u3001\u4ECE\u5546\u54C1\u5E93\u9009\u62E9\u6216\u672C\u5730\u4E0A\u4F20",
            "widget": "product-link",
            "default": "https://files.omnimux.ai/templates/explore-v1/sha256/de/de868d4d2bbfc79b25fed342cb58ff096fe38b05cb9ec0f3d5a0e628586414e0.webp"
          },
          "copywriting": {
            "type": "string",
            "title": "\u6838\u5FC3\u5356\u70B9\u4E0E\u65C1\u767D\u5206\u955C",
            "description": "\u586B\u5165 1~3 \u53E5\u6838\u5FC3\u5546\u54C1\u5356\u70B9\uFF0CAI \u5C06\u81EA\u52A8\u878D\u5408\u81F3\u7206\u6B3E\u5206\u955C\u8282\u594F",
            "widget": "textarea",
            "default": "A 15-second commercially styled ad with professional dynamic camera work, showcasing your product's selling points. Simply upload product images, input storyline settings, and characters to get a stunning professional-grade ad for your product."
          },
          "aspect_ratio": {
            "type": "string",
            "title": "\u89C6\u9891\u6210\u7247\u6BD4\u4F8B",
            "description": "\u9009\u62E9\u9002\u7528\u7684\u5E73\u53F0\u64AD\u653E\u6BD4\u4F8B",
            "widget": "ratio-cards",
            "default": "9:16",
            "options": [
              {
                "label": "9:16 \u7AD6\u5C4F (TikTok / Shorts)",
                "value": "9:16"
              },
              {
                "label": "16:9 \u6A2A\u5C4F (YouTube / \u5B98\u7F51)",
                "value": "16:9"
              },
              {
                "label": "1:1 \u65B9\u5C4F (Instagram / \u63A8\u5E7F)",
                "value": "1:1"
              }
            ]
          }
        },
        "required": [
          "product_image",
          "copywriting"
        ],
        "additionalProperties": false
      },
      "fieldMappings": {
        "product_image": {
          "nodeId": "node-slot-product-image",
          "targetField": "mediaUrl",
          "mappingType": "media",
          "widget": "product-link",
          "required": true,
          "defaultValue": "https://files.omnimux.ai/templates/explore-v1/sha256/de/de868d4d2bbfc79b25fed342cb58ff096fe38b05cb9ec0f3d5a0e628586414e0.webp"
        },
        "copywriting": {
          "nodeId": "node-slot-copywriting",
          "targetField": "content",
          "mappingType": "text",
          "widget": "textarea",
          "required": true,
          "defaultValue": "A 15-second commercially styled ad with professional dynamic camera work, showcasing your product's selling points. Simply upload product images, input storyline settings, and characters to get a stunning professional-grade ad for your product."
        },
        "aspect_ratio": {
          "nodeId": "node-video-generation-core",
          "targetField": "params.aspectRatio",
          "mappingType": "param",
          "widget": "ratio-cards",
          "required": false,
          "defaultValue": "9:16"
        }
      },
      "showcase": {
        "mode": "carousel",
        "items": [
          {
            "id": "showcase-app-creatify-product-spotlight-01",
            "title": "\u7206\u6B3E\u6210\u7247\u6548\u679C\u6F14\u793A",
            "mediaType": "video",
            "mediaUrl": "https://files.omnimux.ai/templates/explore-v1/sha256/85/8520202af50b49c3fa7c9e3aadb22bc0a631a7bc22556247b99d1e439f51ef1c.mp4",
            "posterUrl": "https://files.omnimux.ai/templates/explore-v1/sha256/de/de868d4d2bbfc79b25fed342cb58ff096fe38b05cb9ec0f3d5a0e628586414e0.webp"
          }
        ]
      }
    }
  },
  {
    "appId": "app-creatify-fall-down-durability",
    "categoryKey": "durability-test",
    "categoryNameZh": "\u786C\u6838\u8BC4\u6D4B",
    "titleZh": "\u9AD8\u7A7A\u8DCC\u843D\u8010\u7528\u9632\u6454\u4E0E\u6298\u6263\u5B9E\u6D4B",
    "titleEn": "Fall Down: Durability & Discount Showcase",
    "descZh": "\u5EFA\u7ACB\u6781\u5F3A\u54C1\u8D28\u4FE1\u4EFB\uFF1A\u9AD8\u7A7A\u8DCC\u843D\u8010\u6454\u3001\u6781\u9650\u51B2\u51FB\u4E0E\u5B9E\u62CD\u6298\u6263\u529B\u5EA6\u63ED\u6653",
    "descEn": "High impact drop durability test to prove solid product quality",
    "coverUrl": "https://files.omnimux.ai/templates/explore-v1/sha256/e5/e56bb4263c329b23992d51a20496ad4822b62fa0d6195a5cf617c7b203eb027a.webp",
    "previewVideoUrl": "https://files.omnimux.ai/templates/explore-v1/sha256/8b/8b4186752b7953ad7eb34102abe73ff4a6375f9280cca3eb0bcd22e224d5a351.mp4",
    "manifest": {
      "schemaVersion": "1.0.0",
      "appId": "app-creatify-fall-down-durability",
      "version": "1.0.0",
      "workflowBinding": {
        "workspaceId": "ws-app-creatify-fall-down-durability",
        "workflowVersion": 1
      },
      "metadata": {
        "name": "\u9AD8\u7A7A\u8DCC\u843D\u8010\u7528\u9632\u6454\u4E0E\u6298\u6263\u5B9E\u6D4B",
        "category": "video",
        "description": "\u5EFA\u7ACB\u6781\u5F3A\u54C1\u8D28\u4FE1\u4EFB\uFF1A\u9AD8\u7A7A\u8DCC\u843D\u8010\u6454\u3001\u6781\u9650\u51B2\u51FB\u4E0E\u5B9E\u62CD\u6298\u6263\u529B\u5EA6\u63ED\u6653",
        "icon": "video",
        "tags": [
          "creatify",
          "durability-test",
          "e-commerce",
          "viral-video"
        ],
        "author": "OmniMux Official"
      },
      "formSchema": {
        "type": "object",
        "properties": {
          "product_image": {
            "type": "string",
            "title": "\u5546\u54C1\u4E3B\u56FE / \u767D\u5E95\u56FE",
            "placeholder": "\u7C98\u8D34\u5546\u54C1\u94FE\u63A5\uFF0C\u6216\u4ECE\u5546\u54C1\u5E93\u9009\u62E9",
            "description": "\u7C98\u8D34\u5546\u54C1\u94FE\u63A5\u3001\u4ECE\u5546\u54C1\u5E93\u9009\u62E9\u6216\u672C\u5730\u4E0A\u4F20",
            "widget": "product-link",
            "default": "https://files.omnimux.ai/templates/explore-v1/sha256/e5/e56bb4263c329b23992d51a20496ad4822b62fa0d6195a5cf617c7b203eb027a.webp"
          },
          "copywriting": {
            "type": "string",
            "title": "\u6838\u5FC3\u5356\u70B9\u4E0E\u65C1\u767D\u5206\u955C",
            "description": "\u586B\u5165 1~3 \u53E5\u6838\u5FC3\u5546\u54C1\u5356\u70B9\uFF0CAI \u5C06\u81EA\u52A8\u878D\u5408\u81F3\u7206\u6B3E\u5206\u955C\u8282\u594F",
            "widget": "textarea",
            "default": "A 12-second vertical fashion ad template. Suitable for handheld products.\r\n\r\nAfter a natural collision, the model falls backward as the product and discount poster fly toward the camera for two smooth slow-motion close-ups, then return to real-time for a physically realistic landing. Ideal for promoting your product during sale."
          },
          "aspect_ratio": {
            "type": "string",
            "title": "\u89C6\u9891\u6210\u7247\u6BD4\u4F8B",
            "description": "\u9009\u62E9\u9002\u7528\u7684\u5E73\u53F0\u64AD\u653E\u6BD4\u4F8B",
            "widget": "ratio-cards",
            "default": "9:16",
            "options": [
              {
                "label": "9:16 \u7AD6\u5C4F (TikTok / Shorts)",
                "value": "9:16"
              },
              {
                "label": "16:9 \u6A2A\u5C4F (YouTube / \u5B98\u7F51)",
                "value": "16:9"
              },
              {
                "label": "1:1 \u65B9\u5C4F (Instagram / \u63A8\u5E7F)",
                "value": "1:1"
              }
            ]
          }
        },
        "required": [
          "product_image",
          "copywriting"
        ],
        "additionalProperties": false
      },
      "fieldMappings": {
        "product_image": {
          "nodeId": "node-slot-product-image",
          "targetField": "mediaUrl",
          "mappingType": "media",
          "widget": "product-link",
          "required": true,
          "defaultValue": "https://files.omnimux.ai/templates/explore-v1/sha256/e5/e56bb4263c329b23992d51a20496ad4822b62fa0d6195a5cf617c7b203eb027a.webp"
        },
        "copywriting": {
          "nodeId": "node-slot-copywriting",
          "targetField": "content",
          "mappingType": "text",
          "widget": "textarea",
          "required": true,
          "defaultValue": "A 12-second vertical fashion ad template. Suitable for handheld products.\r\n\r\nAfter a natural collision, the model falls backward as the product and discount poster fly toward the camera for two smooth slow-motion close-ups, then return to real-time for a physically realistic landing. Ideal for promoting your product during sale."
        },
        "aspect_ratio": {
          "nodeId": "node-video-generation-core",
          "targetField": "params.aspectRatio",
          "mappingType": "param",
          "widget": "ratio-cards",
          "required": false,
          "defaultValue": "9:16"
        }
      },
      "showcase": {
        "mode": "carousel",
        "items": [
          {
            "id": "showcase-app-creatify-fall-down-durability-01",
            "title": "\u7206\u6B3E\u6210\u7247\u6548\u679C\u6F14\u793A",
            "mediaType": "video",
            "mediaUrl": "https://files.omnimux.ai/templates/explore-v1/sha256/8b/8b4186752b7953ad7eb34102abe73ff4a6375f9280cca3eb0bcd22e224d5a351.mp4",
            "posterUrl": "https://files.omnimux.ai/templates/explore-v1/sha256/e5/e56bb4263c329b23992d51a20496ad4822b62fa0d6195a5cf617c7b203eb027a.webp"
          }
        ]
      }
    }
  }
]);
var FEATURED_APPS_LIST = Object.freeze(
  FEATURED_APPS_CARDS.map((card) => {
    return {
      ...card,
      id: card.appId,
      title: card.titleZh,
      titleEn: card.titleEn,
      description: card.descZh,
      prompt: card.descEn || card.descZh,
      promptZh: card.descZh,
      cover: card.coverUrl,
      thumbnailUrl: card.coverUrl,
      previewVideoUrl: card.previewVideoUrl,
      categorySlug: card.categoryKey,
      type: "app",
      isApp: true,
      manifest: card.manifest || null
    };
  })
);
export {
  FEATURED_APPS_CARDS,
  FEATURED_APPS_LIST
};
