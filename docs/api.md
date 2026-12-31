---
title: remo-code hub v0.1.0
language_tabs:
  - shell: Shell
  - javascript: JavaScript
language_clients:
  - shell: ""
  - javascript: ""
toc_footers: []
includes: []
search: false
highlight_theme: darkula
headingLevel: 2

---

<!-- Generator: Widdershins v4.0.1 -->

<h1 id="remo-code-hub">remo-code hub v0.1.0</h1>

> Scroll down for code samples, example requests and responses. Select a language for code samples from the tabs above or the mobile navigation menu.

REST API for the remo-code hub. Routes are migrated to the OpenAPI surface incrementally; currently covers `/api/profile/cost-today` and `/api/profile/license`. The rest of the hub is plain Hono.

Base URLs:

* <a href="https://app.remo-code.com">https://app.remo-code.com</a>

* <a href="http://localhost:3040">http://localhost:3040</a>

# Authentication

- HTTP Authentication, scheme: bearer A remo-code api_key (`remokey_…`) from Settings → Credentials. Optional scopes: `ext:read` (free reads) and `ext:ask` (spends tokens); `settings:read` / `settings:write` (explicit-only) reach the Settings routes listed in docs/auth.md. A key with NULL scopes keeps legacy full access.

- HTTP Authentication, scheme: bearer 

<h1 id="remo-code-hub-profile">profile</h1>

## Today's spend + daily cost cap

> Code samples

```shell
# You can also use wget
curl -X GET https://app.remo-code.com/api/profile/cost-today \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript

const headers = {
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/profile/cost-today',
{
  method: 'GET',

  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`GET /api/profile/cost-today`

Returns the authenticated user's real accumulated token spend so far today (the same figure the daily cost cap enforces — interactive, Telegram, webhook and scheduled-run turns), their configured daily cap, and percent consumed. Used by the cost-cap UI banner.

> Example responses

> 200 Response

```json
{
  "cost_usd": 0,
  "cap_usd": 0,
  "percent": 0,
  "timezone": "string"
}
```

<h3 id="today's-spend-+-daily-cost-cap-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|Cost snapshot for the current calendar day in the user's timezone|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing or invalid JWT|Inline|

<h3 id="today's-spend-+-daily-cost-cap-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» cost_usd|number|true|none|none|
|» cap_usd|number|true|none|none|
|» percent|number|true|none|none|
|» timezone|string|true|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
bearerAuth
</aside>

## License status for the authenticated user

> Code samples

```shell
# You can also use wget
curl -X GET https://app.remo-code.com/api/profile/license \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript

const headers = {
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/profile/license',
{
  method: 'GET',

  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`GET /api/profile/license`

Returns the user's current license status (mirrored from Titanium Licensing), license id, and the timestamp of the last sync. Used by the web UI's license badge. Auth-gated; NOT license-gated — needed even when the license is expired so the user can see why.

> Example responses

> 200 Response

```json
{
  "status": "active",
  "license_id": "string",
  "checked_at": "string"
}
```

<h3 id="license-status-for-the-authenticated-user-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|License snapshot|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing or invalid session|Inline|

<h3 id="license-status-for-the-authenticated-user-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» status|string|true|none|none|
|» license_id|string¦null|true|none|none|
|» checked_at|string¦null|true|none|none|

#### Enumerated Values

|Property|Value|
|---|---|
|status|active|
|status|expired|
|status|suspended|
|status|banned|
|status|none|
|status|unknown|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
bearerAuth
</aside>

<h1 id="remo-code-hub-sessions">Sessions</h1>

## List local folders awaiting GitHub classification

> Code samples

```shell
# You can also use wget
curl -X GET https://app.remo-code.com/api/sessions/pending-prompts \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript

const headers = {
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/sessions/pending-prompts',
{
  method: 'GET',

  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`GET /api/sessions/pending-prompts`

Returns folders the user's agent/supervisor has reported as not-yet-on-GitHub (or not a git repo at all) and that the user has NOT dismissed. Drives the 'Needs attention' section of the sidebar. See Phase 08 ARCHITECTURE §6.

> Example responses

> 200 Response

```json
{
  "pending": [
    {
      "hostname": "string",
      "project_dir": "string",
      "is_git_repo": true,
      "first_seen_at": "string",
      "last_seen_at": "string"
    }
  ]
}
```

<h3 id="list-local-folders-awaiting-github-classification-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|Pending local repos for the authenticated user|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing or invalid JWT|Inline|

<h3 id="list-local-folders-awaiting-github-classification-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» pending|[object]|true|none|none|
|»» hostname|string|true|none|none|
|»» project_dir|string|true|none|none|
|»» is_git_repo|boolean|true|none|none|
|»» first_seen_at|string|true|none|none|
|»» last_seen_at|string|true|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
bearerAuth
</aside>

## Dismiss a pending local folder

> Code samples

```shell
# You can also use wget
curl -X POST https://app.remo-code.com/api/sessions/dismiss-local \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript
const inputBody = '{
  "hostname": "string",
  "project_dir": "string"
}';
const headers = {
  'Content-Type':'application/json',
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/sessions/dismiss-local',
{
  method: 'POST',
  body: inputBody,
  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`POST /api/sessions/dismiss-local`

Records a user dismissal for `(hostname, project_dir)` and removes the row from `pending_local_repos`. Idempotent — repeated calls return 200 without duplicating dismissals.

> Body parameter

```json
{
  "hostname": "string",
  "project_dir": "string"
}
```

<h3 id="dismiss-a-pending-local-folder-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|body|body|object|false|none|
|» hostname|body|string|true|none|
|» project_dir|body|string|true|none|

> Example responses

> 200 Response

```json
{
  "dismissed": true
}
```

<h3 id="dismiss-a-pending-local-folder-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|Dismissed|Inline|
|400|[Bad Request](https://tools.ietf.org/html/rfc7231#section-6.5.1)|Invalid body|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing or invalid JWT|Inline|

<h3 id="dismiss-a-pending-local-folder-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» dismissed|boolean|true|none|none|

#### Enumerated Values

|Property|Value|
|---|---|
|dismissed|true|

Status Code **400**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
bearerAuth
</aside>

<h1 id="remo-code-hub-repo-groups">repo-groups</h1>

## List the user's repo groups with members

> Code samples

```shell
# You can also use wget
curl -X GET https://app.remo-code.com/api/repo-groups \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript

const headers = {
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/repo-groups',
{
  method: 'GET',

  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`GET /api/repo-groups`

> Example responses

> 200 Response

```json
{
  "groups": [
    {
      "id": "497f6eca-6276-4993-bfeb-53cbbbba6f08",
      "name": "string",
      "sort_order": 0,
      "created_at": "string",
      "updated_at": "string",
      "members": [
        {
          "repo_ident": "github://acme/app",
          "created_at": "string"
        }
      ]
    }
  ]
}
```

<h3 id="list-the-user's-repo-groups-with-members-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|Groups|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing or invalid JWT|Inline|

<h3 id="list-the-user's-repo-groups-with-members-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» groups|[object]|true|none|none|
|»» id|string(uuid)|true|none|none|
|»» name|string|true|none|none|
|»» sort_order|integer|true|none|none|
|»» created_at|string|true|none|none|
|»» updated_at|string|true|none|none|
|»» members|[object]|true|none|none|
|»»» repo_ident|string|true|none|github://owner/repo or path://<abs>|
|»»» created_at|string|true|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
bearerAuth
</aside>

## Create a repo group

> Code samples

```shell
# You can also use wget
curl -X POST https://app.remo-code.com/api/repo-groups \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript
const inputBody = '{
  "name": "string"
}';
const headers = {
  'Content-Type':'application/json',
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/repo-groups',
{
  method: 'POST',
  body: inputBody,
  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`POST /api/repo-groups`

> Body parameter

```json
{
  "name": "string"
}
```

<h3 id="create-a-repo-group-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|body|body|object|false|none|
|» name|body|string|true|none|

> Example responses

> 201 Response

```json
{
  "id": "497f6eca-6276-4993-bfeb-53cbbbba6f08",
  "name": "string",
  "sort_order": 0,
  "created_at": "string",
  "updated_at": "string"
}
```

<h3 id="create-a-repo-group-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|201|[Created](https://tools.ietf.org/html/rfc7231#section-6.3.2)|Created|Inline|
|400|[Bad Request](https://tools.ietf.org/html/rfc7231#section-6.5.1)|Invalid body|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing or invalid JWT|Inline|
|409|[Conflict](https://tools.ietf.org/html/rfc7231#section-6.5.8)|Group name already exists|Inline|

<h3 id="create-a-repo-group-responseschema">Response Schema</h3>

Status Code **201**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» id|string(uuid)|true|none|none|
|» name|string|true|none|none|
|» sort_order|integer|true|none|none|
|» created_at|string|true|none|none|
|» updated_at|string|true|none|none|

Status Code **400**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **409**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
bearerAuth
</aside>

## Bulk-reorder groups by id

> Code samples

```shell
# You can also use wget
curl -X PUT https://app.remo-code.com/api/repo-groups/reorder \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript
const inputBody = '{
  "ordered_ids": [
    "497f6eca-6276-4993-bfeb-53cbbbba6f08"
  ]
}';
const headers = {
  'Content-Type':'application/json',
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/repo-groups/reorder',
{
  method: 'PUT',
  body: inputBody,
  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`PUT /api/repo-groups/reorder`

> Body parameter

```json
{
  "ordered_ids": [
    "497f6eca-6276-4993-bfeb-53cbbbba6f08"
  ]
}
```

<h3 id="bulk-reorder-groups-by-id-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|body|body|object|false|none|
|» ordered_ids|body|[string]|true|none|

> Example responses

> 400 Response

```json
{
  "error": "string"
}
```

<h3 id="bulk-reorder-groups-by-id-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|204|[No Content](https://tools.ietf.org/html/rfc7231#section-6.3.5)|Reordered|None|
|400|[Bad Request](https://tools.ietf.org/html/rfc7231#section-6.5.1)|Invalid body|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing or invalid JWT|Inline|

<h3 id="bulk-reorder-groups-by-id-responseschema">Response Schema</h3>

Status Code **400**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
bearerAuth
</aside>

## Rename and/or reorder a group

> Code samples

```shell
# You can also use wget
curl -X PATCH https://app.remo-code.com/api/repo-groups/{id} \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript
const inputBody = '{
  "name": "string",
  "sort_order": 0
}';
const headers = {
  'Content-Type':'application/json',
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/repo-groups/{id}',
{
  method: 'PATCH',
  body: inputBody,
  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`PATCH /api/repo-groups/{id}`

> Body parameter

```json
{
  "name": "string",
  "sort_order": 0
}
```

<h3 id="rename-and/or-reorder-a-group-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|id|path|string(uuid)|true|none|
|body|body|object|false|none|
|» name|body|string|false|none|
|» sort_order|body|integer|false|none|

> Example responses

> 200 Response

```json
{
  "id": "497f6eca-6276-4993-bfeb-53cbbbba6f08",
  "name": "string",
  "sort_order": 0,
  "created_at": "string",
  "updated_at": "string"
}
```

<h3 id="rename-and/or-reorder-a-group-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|Updated|Inline|
|400|[Bad Request](https://tools.ietf.org/html/rfc7231#section-6.5.1)|Invalid body|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing or invalid JWT|Inline|
|404|[Not Found](https://tools.ietf.org/html/rfc7231#section-6.5.4)|Not found|Inline|
|409|[Conflict](https://tools.ietf.org/html/rfc7231#section-6.5.8)|Group name already exists|Inline|

<h3 id="rename-and/or-reorder-a-group-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» id|string(uuid)|true|none|none|
|» name|string|true|none|none|
|» sort_order|integer|true|none|none|
|» created_at|string|true|none|none|
|» updated_at|string|true|none|none|

Status Code **400**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **404**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **409**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
bearerAuth
</aside>

## Delete a group (members cascade)

> Code samples

```shell
# You can also use wget
curl -X DELETE https://app.remo-code.com/api/repo-groups/{id} \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript

const headers = {
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/repo-groups/{id}',
{
  method: 'DELETE',

  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`DELETE /api/repo-groups/{id}`

<h3 id="delete-a-group-(members-cascade)-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|id|path|string(uuid)|true|none|

> Example responses

> 401 Response

```json
{
  "error": "string"
}
```

<h3 id="delete-a-group-(members-cascade)-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|204|[No Content](https://tools.ietf.org/html/rfc7231#section-6.3.5)|Deleted|None|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing or invalid JWT|Inline|
|404|[Not Found](https://tools.ietf.org/html/rfc7231#section-6.5.4)|Not found|Inline|

<h3 id="delete-a-group-(members-cascade)-responseschema">Response Schema</h3>

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **404**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
bearerAuth
</aside>

## Add a repo to a group (idempotent)

> Code samples

```shell
# You can also use wget
curl -X POST https://app.remo-code.com/api/repo-groups/{id}/members \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript
const inputBody = '{
  "repo_ident": "github://acme/app"
}';
const headers = {
  'Content-Type':'application/json',
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/repo-groups/{id}/members',
{
  method: 'POST',
  body: inputBody,
  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`POST /api/repo-groups/{id}/members`

> Body parameter

```json
{
  "repo_ident": "github://acme/app"
}
```

<h3 id="add-a-repo-to-a-group-(idempotent)-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|id|path|string(uuid)|true|none|
|body|body|object|false|none|
|» repo_ident|body|string|true|github://owner/repo or path://<abs>|

> Example responses

> 400 Response

```json
{
  "error": "string"
}
```

<h3 id="add-a-repo-to-a-group-(idempotent)-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|204|[No Content](https://tools.ietf.org/html/rfc7231#section-6.3.5)|Added|None|
|400|[Bad Request](https://tools.ietf.org/html/rfc7231#section-6.5.1)|Invalid body|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing or invalid JWT|Inline|
|404|[Not Found](https://tools.ietf.org/html/rfc7231#section-6.5.4)|Not found|Inline|

<h3 id="add-a-repo-to-a-group-(idempotent)-responseschema">Response Schema</h3>

Status Code **400**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **404**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
bearerAuth
</aside>

## Replace a group's full member set

> Code samples

```shell
# You can also use wget
curl -X PUT https://app.remo-code.com/api/repo-groups/{id}/members \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript
const inputBody = '{
  "repo_idents": [
    "github://acme/app"
  ]
}';
const headers = {
  'Content-Type':'application/json',
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/repo-groups/{id}/members',
{
  method: 'PUT',
  body: inputBody,
  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`PUT /api/repo-groups/{id}/members`

> Body parameter

```json
{
  "repo_idents": [
    "github://acme/app"
  ]
}
```

<h3 id="replace-a-group's-full-member-set-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|id|path|string(uuid)|true|none|
|body|body|object|false|none|
|» repo_idents|body|[string]|true|none|

> Example responses

> 400 Response

```json
{
  "error": "string"
}
```

<h3 id="replace-a-group's-full-member-set-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|204|[No Content](https://tools.ietf.org/html/rfc7231#section-6.3.5)|Replaced|None|
|400|[Bad Request](https://tools.ietf.org/html/rfc7231#section-6.5.1)|Invalid body|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing or invalid JWT|Inline|
|404|[Not Found](https://tools.ietf.org/html/rfc7231#section-6.5.4)|Not found|Inline|

<h3 id="replace-a-group's-full-member-set-responseschema">Response Schema</h3>

Status Code **400**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **404**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
bearerAuth
</aside>

## Remove a repo from a group (repo_ident URL-encoded)

> Code samples

```shell
# You can also use wget
curl -X DELETE https://app.remo-code.com/api/repo-groups/{id}/members/{repo_ident} \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript

const headers = {
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/repo-groups/{id}/members/{repo_ident}',
{
  method: 'DELETE',

  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`DELETE /api/repo-groups/{id}/members/{repo_ident}`

<h3 id="remove-a-repo-from-a-group-(repo_ident-url-encoded)-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|id|path|string(uuid)|true|none|
|repo_ident|path|string|true|none|

> Example responses

> 401 Response

```json
{
  "error": "string"
}
```

<h3 id="remove-a-repo-from-a-group-(repo_ident-url-encoded)-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|204|[No Content](https://tools.ietf.org/html/rfc7231#section-6.3.5)|Removed|None|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing or invalid JWT|Inline|
|404|[Not Found](https://tools.ietf.org/html/rfc7231#section-6.5.4)|Not found|Inline|

<h3 id="remove-a-repo-from-a-group-(repo_ident-url-encoded)-responseschema">Response Schema</h3>

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **404**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
bearerAuth
</aside>

## Get per-user collapsed group-section ids

> Code samples

```shell
# You can also use wget
curl -X GET https://app.remo-code.com/api/repo-groups/collapse-state \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript

const headers = {
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/repo-groups/collapse-state',
{
  method: 'GET',

  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`GET /api/repo-groups/collapse-state`

> Example responses

> 200 Response

```json
{
  "collapsed_group_ids": [
    "string"
  ]
}
```

<h3 id="get-per-user-collapsed-group-section-ids-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|Collapse state|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing or invalid JWT|Inline|

<h3 id="get-per-user-collapsed-group-section-ids-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» collapsed_group_ids|[string]|true|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
bearerAuth
</aside>

## Replace per-user collapsed group-section ids

> Code samples

```shell
# You can also use wget
curl -X PATCH https://app.remo-code.com/api/repo-groups/collapse-state \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript
const inputBody = '{
  "collapsed_group_ids": [
    "string"
  ]
}';
const headers = {
  'Content-Type':'application/json',
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/repo-groups/collapse-state',
{
  method: 'PATCH',
  body: inputBody,
  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`PATCH /api/repo-groups/collapse-state`

> Body parameter

```json
{
  "collapsed_group_ids": [
    "string"
  ]
}
```

<h3 id="replace-per-user-collapsed-group-section-ids-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|body|body|object|false|none|
|» collapsed_group_ids|body|[string]|true|none|

> Example responses

> 200 Response

```json
{
  "collapsed_group_ids": [
    "string"
  ]
}
```

<h3 id="replace-per-user-collapsed-group-section-ids-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|Collapse state|Inline|
|400|[Bad Request](https://tools.ietf.org/html/rfc7231#section-6.5.1)|Invalid body|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing or invalid JWT|Inline|

<h3 id="replace-per-user-collapsed-group-section-ids-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» collapsed_group_ids|[string]|true|none|none|

Status Code **400**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
bearerAuth
</aside>

<h1 id="remo-code-hub-automation">automation</h1>

## Read the automation kill-switch state visible to the caller

> Code samples

```shell
# You can also use wget
curl -X GET https://app.remo-code.com/api/automation/kill-switch \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript

const headers = {
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/automation/kill-switch',
{
  method: 'GET',

  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`GET /api/automation/kill-switch`

> Example responses

> 200 Response

```json
{
  "env": true,
  "global": {
    "id": "497f6eca-6276-4993-bfeb-53cbbbba6f08",
    "scope": "global",
    "user_id": "string",
    "session_id": "string",
    "engaged": true,
    "reason": "string",
    "engaged_by": "string",
    "engaged_at": "string"
  },
  "user": {
    "id": "497f6eca-6276-4993-bfeb-53cbbbba6f08",
    "scope": "global",
    "user_id": "string",
    "session_id": "string",
    "engaged": true,
    "reason": "string",
    "engaged_by": "string",
    "engaged_at": "string"
  },
  "sessions": [
    {
      "id": "497f6eca-6276-4993-bfeb-53cbbbba6f08",
      "scope": "global",
      "user_id": "string",
      "session_id": "string",
      "engaged": true,
      "reason": "string",
      "engaged_by": "string",
      "engaged_at": "string",
      "session_name": "string",
      "session_deleted": true
    }
  ]
}
```

<h3 id="read-the-automation-kill-switch-state-visible-to-the-caller-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|Env flag, the global row, the caller's user row and session rows. A non-admin sees the global row reduced to {engaged: true} (no engaged_by, reason or id).|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing or invalid JWT|Inline|

<h3 id="read-the-automation-kill-switch-state-visible-to-the-caller-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» env|boolean|true|none|none|
|» global|any|true|none|none|

*anyOf*

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|»» *anonymous*|object|false|none|none|
|»»» id|string(uuid)|true|none|none|
|»»» scope|string|true|none|none|
|»»» user_id|string¦null|true|none|none|
|»»» session_id|string¦null|true|none|none|
|»»» engaged|boolean|true|none|none|
|»»» reason|string¦null|true|none|none|
|»»» engaged_by|string|true|none|none|
|»»» engaged_at|string|true|none|none|

*or*

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|»» *anonymous*|object|false|none|none|
|»»» engaged|boolean|true|none|none|

*or*

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|»» *anonymous*|any|false|none|none|

*continued*

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» user|object¦null|true|none|none|
|»» id|string(uuid)|true|none|none|
|»» scope|string|true|none|none|
|»» user_id|string¦null|true|none|none|
|»» session_id|string¦null|true|none|none|
|»» engaged|boolean|true|none|none|
|»» reason|string¦null|true|none|none|
|»» engaged_by|string|true|none|none|
|»» engaged_at|string|true|none|none|
|» sessions|[object]|true|none|none|
|»» id|string(uuid)|true|none|none|
|»» scope|string|true|none|none|
|»» user_id|string¦null|true|none|none|
|»» session_id|string¦null|true|none|none|
|»» engaged|boolean|true|none|none|
|»» reason|string¦null|true|none|none|
|»» engaged_by|string|true|none|none|
|»» engaged_at|string|true|none|none|
|»» session_name|string¦null|true|none|none|
|»» session_deleted|boolean|true|none|none|

#### Enumerated Values

|Property|Value|
|---|---|
|scope|global|
|scope|user|
|scope|session|
|engaged|true|
|scope|global|
|scope|user|
|scope|session|
|scope|global|
|scope|user|
|scope|session|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
bearerAuth
</aside>

## Engage the kill switch (writes a row only; never stops a running session)

> Code samples

```shell
# You can also use wget
curl -X POST https://app.remo-code.com/api/automation/kill-switch/engage \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript
const inputBody = '{
  "scope": "global",
  "session_id": "string",
  "reason": "string"
}';
const headers = {
  'Content-Type':'application/json',
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/automation/kill-switch/engage',
{
  method: 'POST',
  body: inputBody,
  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`POST /api/automation/kill-switch/engage`

> Body parameter

```json
{
  "scope": "global",
  "session_id": "string",
  "reason": "string"
}
```

<h3 id="engage-the-kill-switch-(writes-a-row-only;-never-stops-a-running-session)-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|body|body|object|false|none|
|» scope|body|string|true|global requires the admin role; user is always the caller; session must be owned by the caller|
|» session_id|body|string|false|Required for session scope|
|» reason|body|string|false|none|

#### Enumerated Values

|Parameter|Value|
|---|---|
|» scope|global|
|» scope|user|
|» scope|session|

> Example responses

> 200 Response

```json
{
  "engaged": true,
  "alreadyEngaged": true,
  "scope": "string"
}
```

<h3 id="engage-the-kill-switch-(writes-a-row-only;-never-stops-a-running-session)-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|Engaged (idempotent)|Inline|
|400|[Bad Request](https://tools.ietf.org/html/rfc7231#section-6.5.1)|Invalid body|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing or invalid JWT|Inline|
|403|[Forbidden](https://tools.ietf.org/html/rfc7231#section-6.5.3)|Global scope requires the admin role|Inline|
|404|[Not Found](https://tools.ietf.org/html/rfc7231#section-6.5.4)|Session not found or not owned by the caller|Inline|

<h3 id="engage-the-kill-switch-(writes-a-row-only;-never-stops-a-running-session)-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» engaged|boolean|true|none|none|
|» alreadyEngaged|boolean|true|none|none|
|» scope|string|true|none|none|

#### Enumerated Values

|Property|Value|
|---|---|
|engaged|true|

Status Code **400**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **403**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» reason|string|true|none|none|

#### Enumerated Values

|Property|Value|
|---|---|
|error|forbidden|
|reason|admin_required|

Status Code **404**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
bearerAuth
</aside>

## Release the kill switch (requires a login under 15 minutes old)

> Code samples

```shell
# You can also use wget
curl -X POST https://app.remo-code.com/api/automation/kill-switch/release \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript
const inputBody = '{
  "scope": "global",
  "session_id": "string",
  "reason": "string"
}';
const headers = {
  'Content-Type':'application/json',
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/automation/kill-switch/release',
{
  method: 'POST',
  body: inputBody,
  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`POST /api/automation/kill-switch/release`

> Body parameter

```json
{
  "scope": "global",
  "session_id": "string",
  "reason": "string"
}
```

<h3 id="release-the-kill-switch-(requires-a-login-under-15-minutes-old)-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|body|body|object|false|none|
|» scope|body|string|true|global requires the admin role; user is always the caller; session must be owned by the caller|
|» session_id|body|string|false|Required for session scope|
|» reason|body|string|false|none|

#### Enumerated Values

|Parameter|Value|
|---|---|
|» scope|global|
|» scope|user|
|» scope|session|

> Example responses

> 200 Response

```json
{
  "released": true,
  "scope": "string"
}
```

<h3 id="release-the-kill-switch-(requires-a-login-under-15-minutes-old)-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|Released flag|Inline|
|400|[Bad Request](https://tools.ietf.org/html/rfc7231#section-6.5.1)|Invalid body|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing or invalid JWT, or re_auth_required|Inline|
|403|[Forbidden](https://tools.ietf.org/html/rfc7231#section-6.5.3)|Global scope requires the admin role|Inline|
|404|[Not Found](https://tools.ietf.org/html/rfc7231#section-6.5.4)|Session not found or not owned by the caller|Inline|

<h3 id="release-the-kill-switch-(requires-a-login-under-15-minutes-old)-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» released|boolean|true|none|none|
|» scope|string|true|none|none|

Status Code **400**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

#### Enumerated Values

|Property|Value|
|---|---|
|error|re_auth_required|

Status Code **403**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» reason|string|true|none|none|

#### Enumerated Values

|Property|Value|
|---|---|
|error|forbidden|
|reason|admin_required|

Status Code **404**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
bearerAuth
</aside>

## List the caller's lifetime automation counters that have a non-zero count

> Code samples

```shell
# You can also use wget
curl -X GET https://app.remo-code.com/api/automation/lifetime \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript

const headers = {
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/automation/lifetime',
{
  method: 'GET',

  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`GET /api/automation/lifetime`

> Example responses

> 200 Response

```json
{
  "cap": 0,
  "total": 0,
  "counters": [
    {
      "counter_key": "string",
      "kind": "task",
      "name": "string",
      "used": 0,
      "last_inject_at": "string"
    }
  ]
}
```

<h3 id="list-the-caller's-lifetime-automation-counters-that-have-a-non-zero-count-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|The cap, and up to 100 counters with the highest count first. used is what the lifetime gate counts since the key's last reset. total also counts keys past the list limit.|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing or invalid JWT|Inline|

<h3 id="list-the-caller's-lifetime-automation-counters-that-have-a-non-zero-count-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» cap|number|true|none|none|
|» total|integer|true|none|none|
|» counters|[object]|true|none|none|
|»» counter_key|string|true|none|none|
|»» kind|string|true|none|none|
|»» name|string¦null|true|none|none|
|»» used|integer|true|none|none|
|»» last_inject_at|string|true|none|none|

#### Enumerated Values

|Property|Value|
|---|---|
|kind|task|
|kind|session|
|kind|heal|
|kind|triage|
|kind|task_qc|
|kind|corch|
|kind|other|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
bearerAuth
</aside>

## Append a lifetime-counter reset marker (requires a login under 15 minutes old)

> Code samples

```shell
# You can also use wget
curl -X POST https://app.remo-code.com/api/automation/lifetime/reset \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript
const inputBody = '{
  "counter_key": "string"
}';
const headers = {
  'Content-Type':'application/json',
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/automation/lifetime/reset',
{
  method: 'POST',
  body: inputBody,
  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`POST /api/automation/lifetime/reset`

> Body parameter

```json
{
  "counter_key": "string"
}
```

<h3 id="append-a-lifetime-counter-reset-marker-(requires-a-login-under-15-minutes-old)-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|body|body|object|false|none|
|» counter_key|body|string|true|none|

> Example responses

> 200 Response

```json
{
  "ok": true,
  "counter_key": "string"
}
```

<h3 id="append-a-lifetime-counter-reset-marker-(requires-a-login-under-15-minutes-old)-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|Reset|Inline|
|400|[Bad Request](https://tools.ietf.org/html/rfc7231#section-6.5.1)|Invalid body|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing or invalid JWT, or re_auth_required|Inline|
|404|[Not Found](https://tools.ietf.org/html/rfc7231#section-6.5.4)|No ledger rows for this counter key and caller|Inline|

<h3 id="append-a-lifetime-counter-reset-marker-(requires-a-login-under-15-minutes-old)-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» ok|boolean|true|none|none|
|» counter_key|string|true|none|none|

#### Enumerated Values

|Property|Value|
|---|---|
|ok|true|

Status Code **400**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

#### Enumerated Values

|Property|Value|
|---|---|
|error|re_auth_required|

Status Code **404**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
bearerAuth
</aside>

## The caller's automated runs in progress that the stop switch covers

> Code samples

```shell
# You can also use wget
curl -X GET https://app.remo-code.com/api/automation/running \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript

const headers = {
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/automation/running',
{
  method: 'GET',

  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`GET /api/automation/running`

> Example responses

> 200 Response

```json
{
  "runs": [
    {
      "session_id": "string",
      "session_name": "string",
      "task_name": "string",
      "left": "in_use",
      "recorded": true
    }
  ]
}
```

<h3 id="the-caller's-automated-runs-in-progress-that-the-stop-switch-covers-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|Runs|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing or invalid JWT|Inline|

<h3 id="the-caller's-automated-runs-in-progress-that-the-stop-switch-covers-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» runs|[object]|true|none|none|
|»» session_id|string|true|none|none|
|»» session_name|string¦null|true|none|none|
|»» task_name|string¦null|true|none|none|
|»» left|string¦null|true|none|Why the run is left running; null = it can be stopped|
|»» recorded|boolean|false|none|false = interrupted, but the run could not be written down as stopped|

#### Enumerated Values

|Property|Value|
|---|---|
|left|in_use|
|left|terminal|
|left|offline|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
bearerAuth
</aside>

## Interrupt those runs (own account only; a session a person is using is left running)

> Code samples

```shell
# You can also use wget
curl -X POST https://app.remo-code.com/api/automation/running/stop \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript

const headers = {
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/automation/running/stop',
{
  method: 'POST',

  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`POST /api/automation/running/stop`

> Example responses

> 200 Response

```json
{
  "stopped": [
    {
      "session_id": "string",
      "session_name": "string",
      "task_name": "string",
      "left": "in_use",
      "recorded": true
    }
  ],
  "left": [
    {
      "session_id": "string",
      "session_name": "string",
      "task_name": "string",
      "left": "in_use",
      "recorded": true
    }
  ]
}
```

<h3 id="interrupt-those-runs-(own-account-only;-a-session-a-person-is-using-is-left-running)-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|What was stopped and what was left running|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing or invalid JWT|Inline|

<h3 id="interrupt-those-runs-(own-account-only;-a-session-a-person-is-using-is-left-running)-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» stopped|[object]|true|none|none|
|»» session_id|string|true|none|none|
|»» session_name|string¦null|true|none|none|
|»» task_name|string¦null|true|none|none|
|»» left|string¦null|true|none|Why the run is left running; null = it can be stopped|
|»» recorded|boolean|false|none|false = interrupted, but the run could not be written down as stopped|
|» left|[object]|true|none|none|
|»» session_id|string|true|none|none|
|»» session_name|string¦null|true|none|none|
|»» task_name|string¦null|true|none|none|
|»» left|string¦null|true|none|Why the run is left running; null = it can be stopped|
|»» recorded|boolean|false|none|false = interrupted, but the run could not be written down as stopped|

#### Enumerated Values

|Property|Value|
|---|---|
|left|in_use|
|left|terminal|
|left|offline|
|left|in_use|
|left|terminal|
|left|offline|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
bearerAuth
</aside>

## What automation did for the caller, newest first

> Code samples

```shell
# You can also use wget
curl -X GET https://app.remo-code.com/api/receipts \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript

const headers = {
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/receipts',
{
  method: 'GET',

  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`GET /api/receipts`

Read-only feed over the existing automation ledgers: automated turns, auto-dev runs, self-heal attempts, client-site work, scheduled-task checks, limits reached, and automation stops and resumes. A global stop never says who engaged it or why.

<h3 id="what-automation-did-for-the-caller,-newest-first-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|kinds|query|string|false|none|
|days|query|integer|false|none|
|before|query|string|false|none|
|limit|query|integer|false|none|

> Example responses

> 200 Response

```json
{
  "receipts": [
    {
      "id": "string",
      "kind": "turn",
      "at": "string",
      "subject": "string",
      "status": "string",
      "detail": "string",
      "repo": "string",
      "url": "string",
      "session_id": "string",
      "session_name": "string",
      "task_id": "string",
      "task_name": "string"
    }
  ],
  "next_cursor": "string",
  "counts": {
    "property1": 0,
    "property2": 0
  }
}
```

<h3 id="what-automation-did-for-the-caller,-newest-first-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|One page. `counts` (receipts per kind in the window) is on the first page only.|Inline|
|400|[Bad Request](https://tools.ietf.org/html/rfc7231#section-6.5.1)|Invalid query parameters|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing or invalid session|Inline|

<h3 id="what-automation-did-for-the-caller,-newest-first-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» receipts|[object]|true|none|none|
|»» id|string|true|none|none|
|»» kind|string|true|none|none|
|»» at|string|true|none|none|
|»» subject|string¦null|true|none|none|
|»» status|string¦null|true|none|none|
|»» detail|string¦null|true|none|none|
|»» repo|string¦null|true|none|none|
|»» url|string¦null|true|none|none|
|»» session_id|string¦null|true|none|none|
|»» session_name|string¦null|true|none|none|
|»» task_id|string¦null|true|none|none|
|»» task_name|string¦null|true|none|none|
|» next_cursor|string¦null|true|none|none|
|» counts|object|false|none|none|
|»» **additionalProperties**|number|false|none|none|

#### Enumerated Values

|Property|Value|
|---|---|
|kind|turn|
|kind|auto_dev|
|kind|heal|
|kind|site_work|
|kind|task_check|
|kind|limit|
|kind|switch|

Status Code **400**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
bearerAuth
</aside>

## Download the caller's receipts as CSV

> Code samples

```shell
# You can also use wget
curl -X GET https://app.remo-code.com/api/receipts/export \
  -H 'Accept: text/csv' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript

const headers = {
  'Accept':'text/csv',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/receipts/export',
{
  method: 'GET',

  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`GET /api/receipts/export`

The audit export: the same rows and tenant scope as GET /api/receipts, newest first, at most 10000 rows. The X-Receipts-Truncated header is set when older rows did not fit.

<h3 id="download-the-caller's-receipts-as-csv-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|kinds|query|string|false|none|
|days|query|integer|false|none|

> Example responses

> 200 Response

> 400 Response

```json
{
  "error": "string"
}
```

<h3 id="download-the-caller's-receipts-as-csv-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|CSV file|string|
|400|[Bad Request](https://tools.ietf.org/html/rfc7231#section-6.5.1)|Invalid query parameters|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing or invalid session|Inline|

<h3 id="download-the-caller's-receipts-as-csv-responseschema">Response Schema</h3>

Status Code **400**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
bearerAuth
</aside>

## The caller's tokens and estimated cost per day

> Code samples

```shell
# You can also use wget
curl -X GET https://app.remo-code.com/api/usage/history \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript

const headers = {
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/usage/history',
{
  method: 'GET',

  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`GET /api/usage/history`

The spend ledger over time, newest first, bucketed in the account's time zone. Days with no usage are absent. cost_usd is a list-price estimate, not billed dollars.

<h3 id="the-caller's-tokens-and-estimated-cost-per-day-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|days|query|integer|false|none|

> Example responses

> 200 Response

```json
{
  "timezone": "string",
  "cost_is_estimate": true,
  "days": [
    {
      "day": "string",
      "tokens": 0,
      "cost_usd": 0
    }
  ]
}
```

<h3 id="the-caller's-tokens-and-estimated-cost-per-day-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|Days with usage|Inline|
|400|[Bad Request](https://tools.ietf.org/html/rfc7231#section-6.5.1)|Invalid query parameters|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing or invalid session|Inline|

<h3 id="the-caller's-tokens-and-estimated-cost-per-day-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» timezone|string|true|none|none|
|» cost_is_estimate|boolean|true|none|none|
|» days|[object]|true|none|none|
|»» day|string|true|none|none|
|»» tokens|number|true|none|none|
|»» cost_usd|number|true|none|none|

Status Code **400**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
bearerAuth
</aside>

## The caller's own automation caps

> Code samples

```shell
# You can also use wget
curl -X GET https://app.remo-code.com/api/automation/caps \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript

const headers = {
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/automation/caps',
{
  method: 'GET',

  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`GET /api/automation/caps`

daily_tokens refuses new automated work once today's tokens reach it (over_account_token_cap); lifetime_injects lowers the lifetime counter cap. null = not set. They only lower the hub's limits and never stop running work.

> Example responses

> 200 Response

```json
{
  "daily_tokens": 1,
  "lifetime_injects": 1,
  "today_tokens": 0,
  "hub": {
    "daily_tokens": 1,
    "lifetime_injects": 0
  }
}
```

<h3 id="the-caller's-own-automation-caps-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|Caps|Inline|
|400|[Bad Request](https://tools.ietf.org/html/rfc7231#section-6.5.1)|invalid_input or above_hub_cap|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing or invalid session|Inline|

<h3 id="the-caller's-own-automation-caps-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» daily_tokens|integer¦null|true|none|none|
|» lifetime_injects|integer¦null|true|none|none|
|» today_tokens|number|true|none|none|
|» hub|object|true|none|none|
|»» daily_tokens|integer¦null|true|none|none|
|»» lifetime_injects|number|true|none|none|

Status Code **400**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
bearerAuth
</aside>

## Set the caller's own automation caps

> Code samples

```shell
# You can also use wget
curl -X PUT https://app.remo-code.com/api/automation/caps \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript
const inputBody = '{
  "daily_tokens": 1,
  "lifetime_injects": 1
}';
const headers = {
  'Content-Type':'application/json',
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/automation/caps',
{
  method: 'PUT',
  body: inputBody,
  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`PUT /api/automation/caps`

daily_tokens refuses new automated work once today's tokens reach it (over_account_token_cap); lifetime_injects lowers the lifetime counter cap. null = not set. They only lower the hub's limits and never stop running work.

> Body parameter

```json
{
  "daily_tokens": 1,
  "lifetime_injects": 1
}
```

<h3 id="set-the-caller's-own-automation-caps-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|body|body|object|false|none|
|» daily_tokens|body|integer¦null|true|none|
|» lifetime_injects|body|integer¦null|true|none|

> Example responses

> 200 Response

```json
{
  "daily_tokens": 1,
  "lifetime_injects": 1,
  "today_tokens": 0,
  "hub": {
    "daily_tokens": 1,
    "lifetime_injects": 0
  }
}
```

<h3 id="set-the-caller's-own-automation-caps-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|Caps|Inline|
|400|[Bad Request](https://tools.ietf.org/html/rfc7231#section-6.5.1)|invalid_input or above_hub_cap|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing or invalid session|Inline|

<h3 id="set-the-caller's-own-automation-caps-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» daily_tokens|integer¦null|true|none|none|
|» lifetime_injects|integer¦null|true|none|none|
|» today_tokens|number|true|none|none|
|» hub|object|true|none|none|
|»» daily_tokens|integer¦null|true|none|none|
|»» lifetime_injects|number|true|none|none|

Status Code **400**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
bearerAuth
</aside>

<h1 id="remo-code-hub-orchestrator">orchestrator</h1>

## Read the caller's throwaway-repo proof run (latest plus up to 5 earlier runs)

> Code samples

```shell
# You can also use wget
curl -X GET https://app.remo-code.com/api/orchestrator/proof \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript

const headers = {
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/orchestrator/proof',
{
  method: 'GET',

  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`GET /api/orchestrator/proof`

> Example responses

> 200 Response

```json
{
  "run": {
    "id": "string",
    "status": "armed",
    "outcome": "string",
    "outcome_detail": "string",
    "repo_ident": "string",
    "branch": "string",
    "base_sha": "string",
    "default_branch": "string",
    "pr_url": "string",
    "pr_number": 0,
    "last_ci_state": "string",
    "last_inject_outcome": "string",
    "protection_shape": "string",
    "ruleset_digest": "string",
    "budgets": {
      "max_injects": 0,
      "max_tokens": 0,
      "max_wall_ms": 0
    },
    "usage": {
      "injects": 0,
      "tokens_hwm": 0
    },
    "bypass_verification": "verified",
    "armed_at": "string",
    "started_at": "string",
    "terminal_at": "string"
  },
  "history": [
    {
      "id": "string",
      "status": "armed",
      "outcome": "string",
      "outcome_detail": "string",
      "repo_ident": "string",
      "branch": "string",
      "base_sha": "string",
      "default_branch": "string",
      "pr_url": "string",
      "pr_number": 0,
      "last_ci_state": "string",
      "last_inject_outcome": "string",
      "protection_shape": "string",
      "ruleset_digest": "string",
      "budgets": {
        "max_injects": 0,
        "max_tokens": 0,
        "max_wall_ms": 0
      },
      "usage": {
        "injects": 0,
        "tokens_hwm": 0
      },
      "bypass_verification": "verified",
      "armed_at": "string",
      "started_at": "string",
      "terminal_at": "string"
    }
  ]
}
```

<h3 id="read-the-caller's-throwaway-repo-proof-run-(latest-plus-up-to-5-earlier-runs)-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|Latest proof run (null when none) and earlier runs, newest first. Read-only; no credentials.|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing or invalid JWT|Inline|
|500|[Internal Server Error](https://tools.ietf.org/html/rfc7231#section-6.6.1)|Internal error (no detail leaked)|Inline|

<h3 id="read-the-caller's-throwaway-repo-proof-run-(latest-plus-up-to-5-earlier-runs)-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» run|object¦null|true|none|none|
|»» id|string|true|none|none|
|»» status|string|true|none|none|
|»» outcome|string¦null|true|none|none|
|»» outcome_detail|string¦null|true|none|none|
|»» repo_ident|string|true|none|none|
|»» branch|string|true|none|none|
|»» base_sha|string|true|none|none|
|»» default_branch|string|true|none|none|
|»» pr_url|string¦null|true|none|none|
|»» pr_number|integer¦null|true|none|none|
|»» last_ci_state|string¦null|true|none|none|
|»» last_inject_outcome|string¦null|true|none|none|
|»» protection_shape|string|true|none|none|
|»» ruleset_digest|string|true|none|First 12 characters of the frozen ruleset digest|
|»» budgets|object|true|none|none|
|»»» max_injects|integer|true|none|none|
|»»» max_tokens|number|true|none|none|
|»»» max_wall_ms|number|true|none|none|
|»» usage|object|true|none|none|
|»»» injects|integer¦null|true|none|Live injects since start; null when the count could not be read|
|»»» tokens_hwm|number|true|none|none|
|»» bypass_verification|string|true|none|none|
|»» armed_at|string|true|none|none|
|»» started_at|string¦null|true|none|none|
|»» terminal_at|string¦null|true|none|none|
|» history|[object]|true|none|none|
|»» id|string|true|none|none|
|»» status|string|true|none|none|
|»» outcome|string¦null|true|none|none|
|»» outcome_detail|string¦null|true|none|none|
|»» repo_ident|string|true|none|none|
|»» branch|string|true|none|none|
|»» base_sha|string|true|none|none|
|»» default_branch|string|true|none|none|
|»» pr_url|string¦null|true|none|none|
|»» pr_number|integer¦null|true|none|none|
|»» last_ci_state|string¦null|true|none|none|
|»» last_inject_outcome|string¦null|true|none|none|
|»» protection_shape|string|true|none|none|
|»» ruleset_digest|string|true|none|First 12 characters of the frozen ruleset digest|
|»» budgets|object|true|none|none|
|»»» max_injects|integer|true|none|none|
|»»» max_tokens|number|true|none|none|
|»»» max_wall_ms|number|true|none|none|
|»» usage|object|true|none|none|
|»»» injects|integer¦null|true|none|Live injects since start; null when the count could not be read|
|»»» tokens_hwm|number|true|none|none|
|»» bypass_verification|string|true|none|none|
|»» armed_at|string|true|none|none|
|»» started_at|string¦null|true|none|none|
|»» terminal_at|string¦null|true|none|none|

#### Enumerated Values

|Property|Value|
|---|---|
|status|armed|
|status|running|
|status|succeeded|
|status|nothing|
|status|terminated|
|status|disarmed|
|bypass_verification|verified|
|bypass_verification|unverified|
|status|armed|
|status|running|
|status|succeeded|
|status|nothing|
|status|terminated|
|status|disarmed|
|bypass_verification|verified|
|bypass_verification|unverified|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **500**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
bearerAuth
</aside>

## Paginated run-log for the authenticated user

> Code samples

```shell
# You can also use wget
curl -X GET https://app.remo-code.com/api/orchestrator/run-log \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript

const headers = {
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/orchestrator/run-log',
{
  method: 'GET',

  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`GET /api/orchestrator/run-log`

Returns routine_run_log rows scoped to the authenticated user, newest first. Pass `session_id` to narrow to a single session; omit for all sessions. Read-only — zero impact on the dispatch path, gates, or caps.

<h3 id="paginated-run-log-for-the-authenticated-user-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|limit|query|integer|false|none|
|offset|query|integer|false|none|
|session_id|query|string|false|none|

> Example responses

> 200 Response

```json
{
  "items": [
    {
      "id": "string",
      "session_id": "string",
      "repo_key": "string",
      "command": "string",
      "decision_rationale": "string",
      "outcome": "string",
      "gap_dimension": "string",
      "pr_url": "string",
      "reviewer_verdict": "string",
      "deploy_verify_result": "string",
      "created_at": "string"
    }
  ],
  "limit": 0,
  "offset": 0
}
```

<h3 id="paginated-run-log-for-the-authenticated-user-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|Paginated run-log entries|Inline|
|400|[Bad Request](https://tools.ietf.org/html/rfc7231#section-6.5.1)|Invalid query parameters|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing or invalid session|Inline|

<h3 id="paginated-run-log-for-the-authenticated-user-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» items|[object]|true|none|none|
|»» id|string|true|none|none|
|»» session_id|string|true|none|none|
|»» repo_key|string¦null|true|none|none|
|»» command|string|true|none|none|
|»» decision_rationale|string¦null|true|none|none|
|»» outcome|string¦null|true|none|none|
|»» gap_dimension|string¦null|true|none|none|
|»» pr_url|string¦null|true|none|none|
|»» reviewer_verdict|string¦null|true|none|none|
|»» deploy_verify_result|string¦null|true|none|none|
|»» created_at|string|true|none|none|
|» limit|number|true|none|none|
|» offset|number|true|none|none|

Status Code **400**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
bearerAuth
</aside>

<h1 id="remo-code-hub-sessions">sessions</h1>

## Launch a fresh session for the external self-heal service (machine surface)

> Code samples

```shell
# You can also use wget
curl -X POST https://app.remo-code.com/api/sessions/heal \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript
const inputBody = '{
  "repo": "string",
  "branch": "string",
  "prompt": "string",
  "model": "string",
  "exclude_supervisor_ids": [
    "string"
  ]
}';
const headers = {
  'Content-Type':'application/json',
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/sessions/heal',
{
  method: 'POST',
  body: inputBody,
  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`POST /api/sessions/heal`

> Body parameter

```json
{
  "repo": "string",
  "branch": "string",
  "prompt": "string",
  "model": "string",
  "exclude_supervisor_ids": [
    "string"
  ]
}
```

<h3 id="launch-a-fresh-session-for-the-external-self-heal-service-(machine-surface)-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|body|body|object|false|none|
|» repo|body|string|true|none|
|» branch|body|string|true|none|
|» prompt|body|string|true|none|
|» model|body|string|false|none|
|» exclude_supervisor_ids|body|[string]|false|none|

> Example responses

> 202 Response

```json
{
  "session_id": "string",
  "target_kind": "supervisor",
  "supervisor_id": "string",
  "url": "string"
}
```

<h3 id="launch-a-fresh-session-for-the-external-self-heal-service-(machine-surface)-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|202|[Accepted](https://tools.ietf.org/html/rfc7231#section-6.3.3)|Session start dispatched|Inline|
|400|[Bad Request](https://tools.ietf.org/html/rfc7231#section-6.5.1)|Invalid body|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing or invalid JWT|Inline|
|500|[Internal Server Error](https://tools.ietf.org/html/rfc7231#section-6.6.1)|Run row could not be inserted|Inline|
|503|[Service Unavailable](https://tools.ietf.org/html/rfc7231#section-6.6.4)|Not started. automation_halted: a kill-switch row (or the env break-glass) covers the caller. lifetime_inject_exhausted: the heal:<userId>:<repo> lifetime budget is spent (owner reset needed). quota_threshold_reached and no_target_available are the pre-existing refusals.|Inline|

<h3 id="launch-a-fresh-session-for-the-external-self-heal-service-(machine-surface)-responseschema">Response Schema</h3>

Status Code **202**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» session_id|string|true|none|none|
|» target_kind|string|true|none|none|
|» supervisor_id|string|false|none|none|
|» url|string|true|none|none|

#### Enumerated Values

|Property|Value|
|---|---|
|target_kind|supervisor|
|target_kind|local_agent|

Status Code **400**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **500**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

#### Enumerated Values

|Property|Value|
|---|---|
|error|automation_halted|
|error|lifetime_inject_exhausted|
|error|quota_threshold_reached|
|error|no_target_available|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
bearerAuth
</aside>

<h1 id="remo-code-hub-orchestrator-tasks">orchestrator-tasks</h1>

## Get a session's orchestrator task + its rows (task null if none)

> Code samples

```shell
# You can also use wget
curl -X GET https://app.remo-code.com/api/orchestrator-tasks/{sessionId} \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript

const headers = {
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/orchestrator-tasks/{sessionId}',
{
  method: 'GET',

  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`GET /api/orchestrator-tasks/{sessionId}`

<h3 id="get-a-session's-orchestrator-task-+-its-rows-(task-null-if-none)-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|sessionId|path|string|true|none|

> Example responses

> 200 Response

```json
{
  "task": {
    "id": "string",
    "user_id": "string",
    "session_id": "string",
    "name": "string",
    "lifecycle_stage": "development",
    "macro_task_type": "dev",
    "enabled": true,
    "created_at": "string",
    "updated_at": "string"
  },
  "rows": [
    {
      "id": "string",
      "task_id": "string",
      "command": "string",
      "enabled": true,
      "schedule_rule": {
        "interval": 0,
        "unit": "minutes",
        "start_at": "string"
      },
      "frequency_label": "string",
      "micro_prompt": "string",
      "sort_order": 0,
      "created_at": "string",
      "updated_at": "string"
    }
  ]
}
```

<h3 id="get-a-session's-orchestrator-task-+-its-rows-(task-null-if-none)-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|Task + rows|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing or invalid JWT|Inline|
|404|[Not Found](https://tools.ietf.org/html/rfc7231#section-6.5.4)|Session not found|Inline|

<h3 id="get-a-session's-orchestrator-task-+-its-rows-(task-null-if-none)-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» task|object¦null|true|none|none|
|»» id|string|true|none|none|
|»» user_id|string|true|none|none|
|»» session_id|string¦null|true|none|none|
|»» name|string|true|none|none|
|»» lifecycle_stage|string|true|none|none|
|»» macro_task_type|string|true|none|none|
|»» enabled|boolean|true|none|none|
|»» created_at|string|true|none|none|
|»» updated_at|string|true|none|none|
|» rows|[object]|true|none|none|
|»» id|string|true|none|none|
|»» task_id|string|true|none|none|
|»» command|string|true|none|none|
|»» enabled|boolean|true|none|none|
|»» schedule_rule|object¦null|true|none|none|
|»»» interval|integer|true|none|none|
|»»» unit|string|true|none|none|
|»»» start_at|string|true|none|none|
|»» frequency_label|string¦null|true|none|none|
|»» micro_prompt|string¦null|true|none|none|
|»» sort_order|integer|true|none|none|
|»» created_at|string|true|none|none|
|»» updated_at|string|true|none|none|

#### Enumerated Values

|Property|Value|
|---|---|
|lifecycle_stage|development|
|lifecycle_stage|beta|
|lifecycle_stage|production-maintenance|
|macro_task_type|dev|
|macro_task_type|maintenance|
|macro_task_type|security|
|macro_task_type|brainstorming|
|unit|minutes|
|unit|hours|
|unit|days|
|unit|weeks|
|unit|months|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **404**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
bearerAuth
</aside>

## Create the one orchestrator task for a session

> Code samples

```shell
# You can also use wget
curl -X POST https://app.remo-code.com/api/orchestrator-tasks/{sessionId} \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript
const inputBody = '{
  "lifecycle_stage": "development",
  "name": "string",
  "macro_task_type": "dev"
}';
const headers = {
  'Content-Type':'application/json',
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/orchestrator-tasks/{sessionId}',
{
  method: 'POST',
  body: inputBody,
  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`POST /api/orchestrator-tasks/{sessionId}`

> Body parameter

```json
{
  "lifecycle_stage": "development",
  "name": "string",
  "macro_task_type": "dev"
}
```

<h3 id="create-the-one-orchestrator-task-for-a-session-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|sessionId|path|string|true|none|
|body|body|object|false|none|
|» lifecycle_stage|body|string|false|none|
|» name|body|string|false|none|
|» macro_task_type|body|string|false|none|

#### Enumerated Values

|Parameter|Value|
|---|---|
|» lifecycle_stage|development|
|» lifecycle_stage|beta|
|» lifecycle_stage|production-maintenance|
|» macro_task_type|dev|
|» macro_task_type|maintenance|
|» macro_task_type|security|
|» macro_task_type|brainstorming|

> Example responses

> 201 Response

```json
{
  "task": {
    "id": "string",
    "user_id": "string",
    "session_id": "string",
    "name": "string",
    "lifecycle_stage": "development",
    "macro_task_type": "dev",
    "enabled": true,
    "created_at": "string",
    "updated_at": "string"
  },
  "rows": [
    {
      "id": "string",
      "task_id": "string",
      "command": "string",
      "enabled": true,
      "schedule_rule": {
        "interval": 0,
        "unit": "minutes",
        "start_at": "string"
      },
      "frequency_label": "string",
      "micro_prompt": "string",
      "sort_order": 0,
      "created_at": "string",
      "updated_at": "string"
    }
  ]
}
```

<h3 id="create-the-one-orchestrator-task-for-a-session-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|201|[Created](https://tools.ietf.org/html/rfc7231#section-6.3.2)|Created|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing or invalid JWT|Inline|
|404|[Not Found](https://tools.ietf.org/html/rfc7231#section-6.5.4)|Session not found|Inline|
|409|[Conflict](https://tools.ietf.org/html/rfc7231#section-6.5.8)|Session already has an orchestrator task|Inline|

<h3 id="create-the-one-orchestrator-task-for-a-session-responseschema">Response Schema</h3>

Status Code **201**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» task|object¦null|true|none|none|
|»» id|string|true|none|none|
|»» user_id|string|true|none|none|
|»» session_id|string¦null|true|none|none|
|»» name|string|true|none|none|
|»» lifecycle_stage|string|true|none|none|
|»» macro_task_type|string|true|none|none|
|»» enabled|boolean|true|none|none|
|»» created_at|string|true|none|none|
|»» updated_at|string|true|none|none|
|» rows|[object]|true|none|none|
|»» id|string|true|none|none|
|»» task_id|string|true|none|none|
|»» command|string|true|none|none|
|»» enabled|boolean|true|none|none|
|»» schedule_rule|object¦null|true|none|none|
|»»» interval|integer|true|none|none|
|»»» unit|string|true|none|none|
|»»» start_at|string|true|none|none|
|»» frequency_label|string¦null|true|none|none|
|»» micro_prompt|string¦null|true|none|none|
|»» sort_order|integer|true|none|none|
|»» created_at|string|true|none|none|
|»» updated_at|string|true|none|none|

#### Enumerated Values

|Property|Value|
|---|---|
|lifecycle_stage|development|
|lifecycle_stage|beta|
|lifecycle_stage|production-maintenance|
|macro_task_type|dev|
|macro_task_type|maintenance|
|macro_task_type|security|
|macro_task_type|brainstorming|
|unit|minutes|
|unit|hours|
|unit|days|
|unit|weeks|
|unit|months|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **404**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **409**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
bearerAuth
</aside>

## Update the task's lifecycle stage and/or macro task type

> Code samples

```shell
# You can also use wget
curl -X PATCH https://app.remo-code.com/api/orchestrator-tasks/{taskId} \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript
const inputBody = '{
  "lifecycle_stage": "development",
  "macro_task_type": "dev"
}';
const headers = {
  'Content-Type':'application/json',
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/orchestrator-tasks/{taskId}',
{
  method: 'PATCH',
  body: inputBody,
  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`PATCH /api/orchestrator-tasks/{taskId}`

> Body parameter

```json
{
  "lifecycle_stage": "development",
  "macro_task_type": "dev"
}
```

<h3 id="update-the-task's-lifecycle-stage-and/or-macro-task-type-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|taskId|path|string|true|none|
|body|body|object|false|none|
|» lifecycle_stage|body|string|false|none|
|» macro_task_type|body|string|false|none|

#### Enumerated Values

|Parameter|Value|
|---|---|
|» lifecycle_stage|development|
|» lifecycle_stage|beta|
|» lifecycle_stage|production-maintenance|
|» macro_task_type|dev|
|» macro_task_type|maintenance|
|» macro_task_type|security|
|» macro_task_type|brainstorming|

> Example responses

> 200 Response

```json
{
  "task": {
    "id": "string",
    "user_id": "string",
    "session_id": "string",
    "name": "string",
    "lifecycle_stage": "development",
    "macro_task_type": "dev",
    "enabled": true,
    "created_at": "string",
    "updated_at": "string"
  }
}
```

<h3 id="update-the-task's-lifecycle-stage-and/or-macro-task-type-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|Updated|Inline|
|400|[Bad Request](https://tools.ietf.org/html/rfc7231#section-6.5.1)|Invalid body|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing or invalid JWT|Inline|
|404|[Not Found](https://tools.ietf.org/html/rfc7231#section-6.5.4)|Task not found|Inline|

<h3 id="update-the-task's-lifecycle-stage-and/or-macro-task-type-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» task|object|true|none|none|
|»» id|string|true|none|none|
|»» user_id|string|true|none|none|
|»» session_id|string¦null|true|none|none|
|»» name|string|true|none|none|
|»» lifecycle_stage|string|true|none|none|
|»» macro_task_type|string|true|none|none|
|»» enabled|boolean|true|none|none|
|»» created_at|string|true|none|none|
|»» updated_at|string|true|none|none|

#### Enumerated Values

|Property|Value|
|---|---|
|lifecycle_stage|development|
|lifecycle_stage|beta|
|lifecycle_stage|production-maintenance|
|macro_task_type|dev|
|macro_task_type|maintenance|
|macro_task_type|security|
|macro_task_type|brainstorming|

Status Code **400**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **404**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
bearerAuth
</aside>

## Apply a lifecycle-stage frequency preset to the rows

> Code samples

```shell
# You can also use wget
curl -X POST https://app.remo-code.com/api/orchestrator-tasks/{taskId}/apply-preset \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript
const inputBody = '{
  "stage": "development",
  "overwrite": true
}';
const headers = {
  'Content-Type':'application/json',
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/orchestrator-tasks/{taskId}/apply-preset',
{
  method: 'POST',
  body: inputBody,
  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`POST /api/orchestrator-tasks/{taskId}/apply-preset`

> Body parameter

```json
{
  "stage": "development",
  "overwrite": true
}
```

<h3 id="apply-a-lifecycle-stage-frequency-preset-to-the-rows-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|taskId|path|string|true|none|
|body|body|object|false|none|
|» stage|body|string|false|none|
|» overwrite|body|boolean|false|none|

#### Enumerated Values

|Parameter|Value|
|---|---|
|» stage|development|
|» stage|beta|
|» stage|production-maintenance|

> Example responses

> 200 Response

```json
{
  "result": null,
  "rows": [
    {
      "id": "string",
      "task_id": "string",
      "command": "string",
      "enabled": true,
      "schedule_rule": {
        "interval": 0,
        "unit": "minutes",
        "start_at": "string"
      },
      "frequency_label": "string",
      "micro_prompt": "string",
      "sort_order": 0,
      "created_at": "string",
      "updated_at": "string"
    }
  ]
}
```

<h3 id="apply-a-lifecycle-stage-frequency-preset-to-the-rows-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|Preset applied|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing or invalid JWT|Inline|
|404|[Not Found](https://tools.ietf.org/html/rfc7231#section-6.5.4)|Task not found|Inline|

<h3 id="apply-a-lifecycle-stage-frequency-preset-to-the-rows-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» result|any|false|none|none|
|» rows|[object]|true|none|none|
|»» id|string|true|none|none|
|»» task_id|string|true|none|none|
|»» command|string|true|none|none|
|»» enabled|boolean|true|none|none|
|»» schedule_rule|object¦null|true|none|none|
|»»» interval|integer|true|none|none|
|»»» unit|string|true|none|none|
|»»» start_at|string|true|none|none|
|»» frequency_label|string¦null|true|none|none|
|»» micro_prompt|string¦null|true|none|none|
|»» sort_order|integer|true|none|none|
|»» created_at|string|true|none|none|
|»» updated_at|string|true|none|none|

#### Enumerated Values

|Property|Value|
|---|---|
|unit|minutes|
|unit|hours|
|unit|days|
|unit|weeks|
|unit|months|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **404**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
bearerAuth
</aside>

## Add a command row or a micro-prompt row

> Code samples

```shell
# You can also use wget
curl -X POST https://app.remo-code.com/api/orchestrator-tasks/{taskId}/rows \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript
const inputBody = '{
  "command": "string",
  "micro_prompt": "string",
  "enabled": true,
  "frequency_label": "string",
  "schedule_rule": {
    "interval": 0,
    "unit": "minutes",
    "start_at": "string"
  },
  "sort_order": 0
}';
const headers = {
  'Content-Type':'application/json',
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/orchestrator-tasks/{taskId}/rows',
{
  method: 'POST',
  body: inputBody,
  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`POST /api/orchestrator-tasks/{taskId}/rows`

> Body parameter

```json
{
  "command": "string",
  "micro_prompt": "string",
  "enabled": true,
  "frequency_label": "string",
  "schedule_rule": {
    "interval": 0,
    "unit": "minutes",
    "start_at": "string"
  },
  "sort_order": 0
}
```

<h3 id="add-a-command-row-or-a-micro-prompt-row-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|taskId|path|string|true|none|
|body|body|object|false|none|
|» command|body|string|false|none|
|» micro_prompt|body|string|false|none|
|» enabled|body|boolean|false|none|
|» frequency_label|body|string|false|none|
|» schedule_rule|body|object¦null|false|none|
|»» interval|body|integer|true|none|
|»» unit|body|string|true|none|
|»» start_at|body|string|true|none|
|» sort_order|body|integer|false|none|

#### Enumerated Values

|Parameter|Value|
|---|---|
|»» unit|minutes|
|»» unit|hours|
|»» unit|days|
|»» unit|weeks|
|»» unit|months|

> Example responses

> 201 Response

```json
{
  "row": {
    "id": "string",
    "task_id": "string",
    "command": "string",
    "enabled": true,
    "schedule_rule": {
      "interval": 0,
      "unit": "minutes",
      "start_at": "string"
    },
    "frequency_label": "string",
    "micro_prompt": "string",
    "sort_order": 0,
    "created_at": "string",
    "updated_at": "string"
  }
}
```

<h3 id="add-a-command-row-or-a-micro-prompt-row-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|201|[Created](https://tools.ietf.org/html/rfc7231#section-6.3.2)|Created|Inline|
|400|[Bad Request](https://tools.ietf.org/html/rfc7231#section-6.5.1)|Invalid body|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing or invalid JWT|Inline|
|404|[Not Found](https://tools.ietf.org/html/rfc7231#section-6.5.4)|Task not found|Inline|

<h3 id="add-a-command-row-or-a-micro-prompt-row-responseschema">Response Schema</h3>

Status Code **201**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» row|object|true|none|none|
|»» id|string|true|none|none|
|»» task_id|string|true|none|none|
|»» command|string|true|none|none|
|»» enabled|boolean|true|none|none|
|»» schedule_rule|object¦null|true|none|none|
|»»» interval|integer|true|none|none|
|»»» unit|string|true|none|none|
|»»» start_at|string|true|none|none|
|»» frequency_label|string¦null|true|none|none|
|»» micro_prompt|string¦null|true|none|none|
|»» sort_order|integer|true|none|none|
|»» created_at|string|true|none|none|
|»» updated_at|string|true|none|none|

#### Enumerated Values

|Property|Value|
|---|---|
|unit|minutes|
|unit|hours|
|unit|days|
|unit|weeks|
|unit|months|

Status Code **400**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **404**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
bearerAuth
</aside>

## Update a row (enabled / frequency / schedule_rule / micro_prompt / sort_order)

> Code samples

```shell
# You can also use wget
curl -X PATCH https://app.remo-code.com/api/orchestrator-tasks/rows/{rowId} \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript
const inputBody = '{
  "enabled": true,
  "frequency_label": "string",
  "micro_prompt": "string",
  "schedule_rule": {
    "interval": 0,
    "unit": "minutes",
    "start_at": "string"
  },
  "sort_order": 0
}';
const headers = {
  'Content-Type':'application/json',
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/orchestrator-tasks/rows/{rowId}',
{
  method: 'PATCH',
  body: inputBody,
  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`PATCH /api/orchestrator-tasks/rows/{rowId}`

> Body parameter

```json
{
  "enabled": true,
  "frequency_label": "string",
  "micro_prompt": "string",
  "schedule_rule": {
    "interval": 0,
    "unit": "minutes",
    "start_at": "string"
  },
  "sort_order": 0
}
```

<h3 id="update-a-row-(enabled-/-frequency-/-schedule_rule-/-micro_prompt-/-sort_order)-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|rowId|path|string|true|none|
|body|body|object|false|none|
|» enabled|body|boolean|false|none|
|» frequency_label|body|string¦null|false|none|
|» micro_prompt|body|string¦null|false|none|
|» schedule_rule|body|object¦null|false|none|
|»» interval|body|integer|true|none|
|»» unit|body|string|true|none|
|»» start_at|body|string|true|none|
|» sort_order|body|integer|false|none|

#### Enumerated Values

|Parameter|Value|
|---|---|
|»» unit|minutes|
|»» unit|hours|
|»» unit|days|
|»» unit|weeks|
|»» unit|months|

> Example responses

> 200 Response

```json
{
  "row": {
    "id": "string",
    "task_id": "string",
    "command": "string",
    "enabled": true,
    "schedule_rule": {
      "interval": 0,
      "unit": "minutes",
      "start_at": "string"
    },
    "frequency_label": "string",
    "micro_prompt": "string",
    "sort_order": 0,
    "created_at": "string",
    "updated_at": "string"
  }
}
```

<h3 id="update-a-row-(enabled-/-frequency-/-schedule_rule-/-micro_prompt-/-sort_order)-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|Updated|Inline|
|400|[Bad Request](https://tools.ietf.org/html/rfc7231#section-6.5.1)|Invalid body|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing or invalid JWT|Inline|
|404|[Not Found](https://tools.ietf.org/html/rfc7231#section-6.5.4)|Row not found|Inline|

<h3 id="update-a-row-(enabled-/-frequency-/-schedule_rule-/-micro_prompt-/-sort_order)-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» row|object|true|none|none|
|»» id|string|true|none|none|
|»» task_id|string|true|none|none|
|»» command|string|true|none|none|
|»» enabled|boolean|true|none|none|
|»» schedule_rule|object¦null|true|none|none|
|»»» interval|integer|true|none|none|
|»»» unit|string|true|none|none|
|»»» start_at|string|true|none|none|
|»» frequency_label|string¦null|true|none|none|
|»» micro_prompt|string¦null|true|none|none|
|»» sort_order|integer|true|none|none|
|»» created_at|string|true|none|none|
|»» updated_at|string|true|none|none|

#### Enumerated Values

|Property|Value|
|---|---|
|unit|minutes|
|unit|hours|
|unit|days|
|unit|weeks|
|unit|months|

Status Code **400**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **404**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
bearerAuth
</aside>

## Delete a row

> Code samples

```shell
# You can also use wget
curl -X DELETE https://app.remo-code.com/api/orchestrator-tasks/rows/{rowId} \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript

const headers = {
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/orchestrator-tasks/rows/{rowId}',
{
  method: 'DELETE',

  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`DELETE /api/orchestrator-tasks/rows/{rowId}`

<h3 id="delete-a-row-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|rowId|path|string|true|none|

> Example responses

> 200 Response

```json
{
  "ok": true
}
```

<h3 id="delete-a-row-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|Deleted|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing or invalid JWT|Inline|
|404|[Not Found](https://tools.ietf.org/html/rfc7231#section-6.5.4)|Row not found|Inline|

<h3 id="delete-a-row-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» ok|boolean|true|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **404**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
bearerAuth
</aside>

## Bulk-reorder a task's rows by id

> Code samples

```shell
# You can also use wget
curl -X POST https://app.remo-code.com/api/orchestrator-tasks/{taskId}/rows/reorder \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript
const inputBody = '{
  "ordered_ids": [
    "string"
  ]
}';
const headers = {
  'Content-Type':'application/json',
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/orchestrator-tasks/{taskId}/rows/reorder',
{
  method: 'POST',
  body: inputBody,
  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`POST /api/orchestrator-tasks/{taskId}/rows/reorder`

> Body parameter

```json
{
  "ordered_ids": [
    "string"
  ]
}
```

<h3 id="bulk-reorder-a-task's-rows-by-id-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|taskId|path|string|true|none|
|body|body|object|false|none|
|» ordered_ids|body|[string]|true|none|

> Example responses

> 200 Response

```json
{
  "rows": [
    {
      "id": "string",
      "task_id": "string",
      "command": "string",
      "enabled": true,
      "schedule_rule": {
        "interval": 0,
        "unit": "minutes",
        "start_at": "string"
      },
      "frequency_label": "string",
      "micro_prompt": "string",
      "sort_order": 0,
      "created_at": "string",
      "updated_at": "string"
    }
  ]
}
```

<h3 id="bulk-reorder-a-task's-rows-by-id-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|Reordered|Inline|
|400|[Bad Request](https://tools.ietf.org/html/rfc7231#section-6.5.1)|Invalid body|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing or invalid JWT|Inline|
|404|[Not Found](https://tools.ietf.org/html/rfc7231#section-6.5.4)|Task not found|Inline|

<h3 id="bulk-reorder-a-task's-rows-by-id-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» rows|[object]|true|none|none|
|»» id|string|true|none|none|
|»» task_id|string|true|none|none|
|»» command|string|true|none|none|
|»» enabled|boolean|true|none|none|
|»» schedule_rule|object¦null|true|none|none|
|»»» interval|integer|true|none|none|
|»»» unit|string|true|none|none|
|»»» start_at|string|true|none|none|
|»» frequency_label|string¦null|true|none|none|
|»» micro_prompt|string¦null|true|none|none|
|»» sort_order|integer|true|none|none|
|»» created_at|string|true|none|none|
|»» updated_at|string|true|none|none|

#### Enumerated Values

|Property|Value|
|---|---|
|unit|minutes|
|unit|hours|
|unit|days|
|unit|weeks|
|unit|months|

Status Code **400**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **404**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
bearerAuth
</aside>

<h1 id="remo-code-hub-tasks">Tasks</h1>

## Predefined GSD scheduled-task templates

> Code samples

```shell
# You can also use wget
curl -X GET https://app.remo-code.com/api/tasks/templates \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript

const headers = {
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/tasks/templates',
{
  method: 'GET',

  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`GET /api/tasks/templates`

Returns the static, read-only catalog of GSD task templates (Run dev, Audit, Review PRs, Plan). A template pre-fills a normal scheduled-task CREATE — it is sugar over the existing payload (no new table). Each carries an injected GSD slash prompt, default cadence, guardrails (non-bypassable cost cap, plan-first), and default post-run actions.

> Example responses

> 200 Response

```json
{
  "templates": [
    {
      "id": "gsd_run",
      "label": "string",
      "description": "string",
      "promptTemplate": "string",
      "taskType": "dev",
      "defaultCron": "string",
      "cadenceLabel": "string",
      "requiredInputs": [
        "target_session"
      ],
      "guardrails": {
        "planFirst": true,
        "autoMerge": true,
        "inheritCostCap": true
      },
      "defaultPostRunActions": [
        {
          "type": "notify_telegram",
          "on": "success",
          "config": {
            "property1": null,
            "property2": null
          }
        }
      ],
      "category": "gsd"
    }
  ]
}
```

<h3 id="predefined-gsd-scheduled-task-templates-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|GSD template catalog|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing or invalid session|Inline|

<h3 id="predefined-gsd-scheduled-task-templates-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» templates|[object]|true|none|none|
|»» id|string|true|none|none|
|»» label|string|true|none|none|
|»» description|string|true|none|none|
|»» promptTemplate|string|true|none|none|
|»» taskType|string|true|none|none|
|»» defaultCron|string|true|none|none|
|»» cadenceLabel|string|true|none|none|
|»» requiredInputs|[string]|true|none|none|
|»» guardrails|object|true|none|none|
|»»» planFirst|boolean|true|none|none|
|»»» autoMerge|boolean|true|none|none|
|»»» inheritCostCap|boolean|true|none|none|
|»» defaultPostRunActions|[object]|true|none|none|
|»»» type|string|true|none|none|
|»»» on|string|true|none|none|
|»»» config|object|true|none|none|
|»»»» **additionalProperties**|any|false|none|none|
|»» category|string|true|none|none|

#### Enumerated Values

|Property|Value|
|---|---|
|id|gsd_run|
|id|gsd_audit|
|id|gsd_review|
|id|gsd_plan|
|taskType|dev|
|inheritCostCap|true|
|type|notify_telegram|
|type|github_issue|
|on|success|
|on|failure|
|on|always|
|category|gsd|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
bearerAuth
</aside>

<h1 id="remo-code-hub-feedback">feedback</h1>

## Submit end-user feedback (screenshot + description) into the bound session

> Code samples

```shell
# You can also use wget
curl -X POST https://app.remo-code.com/api/feedback/{token} \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json'

```

```javascript
const inputBody = '{
  "comment": "string",
  "screenshot": "string",
  "page_url": "string",
  "console_errors": "string"
}';
const headers = {
  'Content-Type':'application/json',
  'Accept':'application/json'
};

fetch('https://app.remo-code.com/api/feedback/{token}',
{
  method: 'POST',
  body: inputBody,
  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`POST /api/feedback/{token}`

Public, unauthenticated-by-design. The opaque `fb_` token in the URL IS the credential (SHA-256-hashed lookup against feedback_keys). Accepts a bug description, optional screenshot (base64 data-URI), page URL, and captured console errors, and dispatches them into the app's bound remo-code session via the shared cost-capped dispatch pipeline. Bounded by per-token + per-IP rate limits and the non-bypassable daily cost cap.

> Body parameter

```json
{
  "comment": "string",
  "screenshot": "string",
  "page_url": "string",
  "console_errors": "string"
}
```

<h3 id="submit-end-user-feedback-(screenshot-+-description)-into-the-bound-session-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|token|path|string|true|none|
|body|body|object|false|none|
|» comment|body|string|true|Required bug/feedback description.|
|» screenshot|body|string|false|Optional base64 data-URI image (image/png|jpeg|gif|webp), ≤~10MB.|
|» page_url|body|string|false|none|
|» console_errors|body|string|false|none|

> Example responses

> 202 Response

```json
{
  "ok": true,
  "status": "string"
}
```

<h3 id="submit-end-user-feedback-(screenshot-+-description)-into-the-bound-session-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|202|[Accepted](https://tools.ietf.org/html/rfc7231#section-6.3.3)|Accepted + dispatched (fire-and-forget)|Inline|
|400|[Bad Request](https://tools.ietf.org/html/rfc7231#section-6.5.1)|Missing/invalid comment or screenshot|Inline|
|403|[Forbidden](https://tools.ietf.org/html/rfc7231#section-6.5.3)|Feedback key disabled|Inline|
|404|[Not Found](https://tools.ietf.org/html/rfc7231#section-6.5.4)|Unknown token|Inline|
|413|[Payload Too Large](https://tools.ietf.org/html/rfc7231#section-6.5.11)|Payload too large (comment/screenshot/console_errors cap)|Inline|
|429|[Too Many Requests](https://tools.ietf.org/html/rfc6585#section-4)|Rate limited (per-token or per-IP)|Inline|

<h3 id="submit-end-user-feedback-(screenshot-+-description)-into-the-bound-session-responseschema">Response Schema</h3>

Status Code **202**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» ok|boolean|true|none|none|
|» status|string|true|none|none|

Status Code **400**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **403**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **404**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **413**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **429**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

<aside class="success">
This operation does not require authentication
</aside>

<h1 id="remo-code-hub-cloud-sessions">cloud-sessions</h1>

## Post a claude.ai cloud session's finished turn into its linked remo session

> Code samples

```shell
# You can also use wget
curl -X POST https://app.remo-code.com/api/cloud-hook/reply \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript
const inputBody = '{
  "cloud_session_id": "cse_01ABC...",
  "text": "string",
  "model": "string",
  "usage": {
    "input_tokens": 0,
    "output_tokens": 0,
    "cache_creation_input_tokens": 0,
    "cache_read_input_tokens": 0
  }
}';
const headers = {
  'Content-Type':'application/json',
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/cloud-hook/reply',
{
  method: 'POST',
  body: inputBody,
  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`POST /api/cloud-hook/reply`

Called by the remo Stop hook (tools/cloud-hook/remo-cloud-stop-hook.mjs) running INSIDE a claude.ai cloud session. Auth: api_key Bearer whose scopes EXPLICITLY include `cloud:hook` (a legacy NULL-scopes key is refused). An unknown cloud_session_id is auto-linked to a new remo session. The text is stored as an assistant message (data, never instructions); reported usage is recorded in token_usage (runner_type='cloud') and counts against the owner's daily cost + token caps.

> Body parameter

```json
{
  "cloud_session_id": "cse_01ABC...",
  "text": "string",
  "model": "string",
  "usage": {
    "input_tokens": 0,
    "output_tokens": 0,
    "cache_creation_input_tokens": 0,
    "cache_read_input_tokens": 0
  }
}
```

<h3 id="post-a-claude.ai-cloud-session's-finished-turn-into-its-linked-remo-session-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|body|body|object|false|none|
|» cloud_session_id|body|string|true|none|
|» text|body|string|true|none|
|» model|body|string¦null|false|none|
|» usage|body|object¦null|false|none|
|»» input_tokens|body|integer|false|none|
|»» output_tokens|body|integer|false|none|
|»» cache_creation_input_tokens|body|integer|false|none|
|»» cache_read_input_tokens|body|integer|false|none|

> Example responses

> 202 Response

```json
{
  "ok": true,
  "session_id": "string",
  "message_id": "string",
  "linked": true
}
```

<h3 id="post-a-claude.ai-cloud-session's-finished-turn-into-its-linked-remo-session-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|202|[Accepted](https://tools.ietf.org/html/rfc7231#section-6.3.3)|Stored and broadcast|Inline|
|400|[Bad Request](https://tools.ietf.org/html/rfc7231#section-6.5.1)|Invalid JSON or body|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing/unknown api key|Inline|
|403|[Forbidden](https://tools.ietf.org/html/rfc7231#section-6.5.3)|Key lacks the explicit cloud:hook scope|Inline|
|413|[Payload Too Large](https://tools.ietf.org/html/rfc7231#section-6.5.11)|Body over 512KB|Inline|
|429|[Too Many Requests](https://tools.ietf.org/html/rfc6585#section-4)|Rate limited|Inline|

<h3 id="post-a-claude.ai-cloud-session's-finished-turn-into-its-linked-remo-session-responseschema">Response Schema</h3>

Status Code **202**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» ok|boolean|true|none|none|
|» session_id|string|true|none|none|
|» message_id|string|true|none|none|
|» linked|boolean|true|none|none|

Status Code **400**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **403**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» required|string|true|none|none|

Status Code **413**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **429**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
apiKeyAuth
</aside>

## Link a claude.ai cloud session to a remo session

> Code samples

```shell
# You can also use wget
curl -X POST https://app.remo-code.com/api/sessions/cloud \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript
const inputBody = '{
  "cloud_session_id": "string",
  "name": "string"
}';
const headers = {
  'Content-Type':'application/json',
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/sessions/cloud',
{
  method: 'POST',
  body: inputBody,
  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`POST /api/sessions/cloud`

Accepts a bare `cse_…`/`session_…` id or a claude.ai/code URL. Idempotent: re-linking returns the existing session (200). Messages sent to the linked session are queued into the cloud session via a supervisor's `claude -p --cloud <id>`.

> Body parameter

```json
{
  "cloud_session_id": "string",
  "name": "string"
}
```

<h3 id="link-a-claude.ai-cloud-session-to-a-remo-session-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|body|body|object|false|none|
|» cloud_session_id|body|string|true|none|
|» name|body|string|false|none|

> Example responses

> 200 Response

```json
{
  "session_id": "string",
  "name": "string",
  "cloud_session_id": "string",
  "created": true
}
```

<h3 id="link-a-claude.ai-cloud-session-to-a-remo-session-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|Already linked|Inline|
|201|[Created](https://tools.ietf.org/html/rfc7231#section-6.3.2)|Linked (new session)|Inline|
|400|[Bad Request](https://tools.ietf.org/html/rfc7231#section-6.5.1)|Invalid input or cloud session id|Inline|

<h3 id="link-a-claude.ai-cloud-session-to-a-remo-session-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» session_id|string|true|none|none|
|» name|string|true|none|none|
|» cloud_session_id|string|true|none|none|
|» created|boolean|true|none|none|

Status Code **201**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» session_id|string|true|none|none|
|» name|string|true|none|none|
|» cloud_session_id|string|true|none|none|
|» created|boolean|true|none|none|

Status Code **400**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
bearerAuth
</aside>

<h1 id="remo-code-hub-ext">ext</h1>

## List the caller's sessions (FREE — zero tokens)

> Code samples

```shell
# You can also use wget
curl -X GET https://app.remo-code.com/api/ext/sessions \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript

const headers = {
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/ext/sessions',
{
  method: 'GET',

  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`GET /api/ext/sessions`

> Example responses

> 200 Response

```json
{
  "sessions": [
    {
      "id": "string",
      "name": "string",
      "repo_ident": "string",
      "project_dir": "string",
      "runner_type": "string",
      "active": true,
      "last_activity": "string"
    }
  ]
}
```

<h3 id="list-the-caller's-sessions-(free-—-zero-tokens)-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|Sessions|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing/invalid api key|Inline|
|403|[Forbidden](https://tools.ietf.org/html/rfc7231#section-6.5.3)|Key lacks the ext:read scope|Inline|

<h3 id="list-the-caller's-sessions-(free-—-zero-tokens)-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» sessions|[object]|true|none|none|
|»» id|string|true|none|none|
|»» name|string|true|none|none|
|»» repo_ident|string¦null|true|none|none|
|»» project_dir|string¦null|true|none|none|
|»» runner_type|string|true|none|none|
|»» active|boolean|true|none|none|
|»» last_activity|string¦null|true|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

Status Code **403**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
apiKeyAuth
</aside>

## Tail of the session's on-disk CLI transcript (FREE — zero tokens, no PTY write)

> Code samples

```shell
# You can also use wget
curl -X GET https://app.remo-code.com/api/ext/sessions/{id}/transcript \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript

const headers = {
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/ext/sessions/{id}/transcript',
{
  method: 'GET',

  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`GET /api/ext/sessions/{id}/transcript`

Proxied to the supervisor host's allowlisted READ-ONLY `session_transcript_tail` command. Works for pty-interactive sessions too. Byte-capped.

<h3 id="tail-of-the-session's-on-disk-cli-transcript-(free-—-zero-tokens,-no-pty-write)-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|id|path|string|true|none|
|tail|query|integer|false|none|

> Example responses

> 200 Response

```json
{
  "session_id": "string",
  "turns": [
    {
      "role": "string",
      "text": "string"
    }
  ],
  "truncated": true
}
```

<h3 id="tail-of-the-session's-on-disk-cli-transcript-(free-—-zero-tokens,-no-pty-write)-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|Transcript tail|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing/invalid api key|Inline|
|404|[Not Found](https://tools.ietf.org/html/rfc7231#section-6.5.4)|No such session|Inline|
|409|[Conflict](https://tools.ietf.org/html/rfc7231#section-6.5.8)|Session has no project_dir|Inline|
|502|[Bad Gateway](https://tools.ietf.org/html/rfc7231#section-6.6.3)|Supervisor could not read the transcript|Inline|
|503|[Service Unavailable](https://tools.ietf.org/html/rfc7231#section-6.6.4)|No (or ambiguous) online supervisor for this user|Inline|

<h3 id="tail-of-the-session's-on-disk-cli-transcript-(free-—-zero-tokens,-no-pty-write)-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» session_id|string|true|none|none|
|» turns|[object]|true|none|none|
|»» role|string|true|none|none|
|»» text|string|true|none|none|
|» truncated|boolean|true|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

Status Code **404**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

Status Code **409**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

Status Code **502**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

Status Code **503**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
apiKeyAuth
</aside>

## The session project's memory files (FREE — zero tokens, no PTY write)

> Code samples

```shell
# You can also use wget
curl -X GET https://app.remo-code.com/api/ext/sessions/{id}/memory \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript

const headers = {
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/ext/sessions/{id}/memory',
{
  method: 'GET',

  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`GET /api/ext/sessions/{id}/memory`

<h3 id="the-session-project's-memory-files-(free-—-zero-tokens,-no-pty-write)-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|id|path|string|true|none|

> Example responses

> 200 Response

```json
{
  "session_id": "string",
  "files": [
    {
      "name": "string",
      "content": "string"
    }
  ],
  "truncated": true
}
```

<h3 id="the-session-project's-memory-files-(free-—-zero-tokens,-no-pty-write)-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|Memory files|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing/invalid api key|Inline|
|404|[Not Found](https://tools.ietf.org/html/rfc7231#section-6.5.4)|No such session|Inline|
|502|[Bad Gateway](https://tools.ietf.org/html/rfc7231#section-6.6.3)|Supervisor could not read memory|Inline|
|503|[Service Unavailable](https://tools.ietf.org/html/rfc7231#section-6.6.4)|No (or ambiguous) online supervisor|Inline|

<h3 id="the-session-project's-memory-files-(free-—-zero-tokens,-no-pty-write)-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» session_id|string|true|none|none|
|» files|[object]|true|none|none|
|»» name|string|true|none|none|
|»» content|string|true|none|none|
|» truncated|boolean|true|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

Status Code **404**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

Status Code **502**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

Status Code **503**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
apiKeyAuth
</aside>

## Cheap status roll-up for a session (FREE)

> Code samples

```shell
# You can also use wget
curl -X GET https://app.remo-code.com/api/ext/sessions/{id}/state \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript

const headers = {
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/ext/sessions/{id}/state',
{
  method: 'GET',

  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`GET /api/ext/sessions/{id}/state`

<h3 id="cheap-status-roll-up-for-a-session-(free)-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|id|path|string|true|none|

> Example responses

> 200 Response

```json
{
  "session_id": "string",
  "repo_ident": "string",
  "runner_type": "string",
  "active": true,
  "status": "string",
  "last_activity": "string",
  "last_assistant_message_at": "string",
  "open_session_runs": 0
}
```

<h3 id="cheap-status-roll-up-for-a-session-(free)-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|State|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing/invalid api key|Inline|
|404|[Not Found](https://tools.ietf.org/html/rfc7231#section-6.5.4)|No such session|Inline|

<h3 id="cheap-status-roll-up-for-a-session-(free)-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» session_id|string|true|none|none|
|» repo_ident|string¦null|true|none|none|
|» runner_type|string|true|none|none|
|» active|boolean|true|none|none|
|» status|string|true|none|none|
|» last_activity|string¦null|true|none|none|
|» last_assistant_message_at|string¦null|true|none|none|
|» open_session_runs|integer|true|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

Status Code **404**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
apiKeyAuth
</aside>

## Ask the session a question (PAID — spends tokens)

> Code samples

```shell
# You can also use wget
curl -X POST https://app.remo-code.com/api/ext/sessions/{id}/ask \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript
const inputBody = '{
  "question": "string",
  "context": "string",
  "wait_ms": 0,
  "include_transcript": true,
  "include_memory": true
}';
const headers = {
  'Content-Type':'application/json',
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/ext/sessions/{id}/ask',
{
  method: 'POST',
  body: inputBody,
  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`POST /api/ext/sessions/{id}/ask`

Dispatches a short-lived stream-json ask-session bound to the target's project_dir (the human's PTY is NEVER written to). Rides the non-bypassable daily cost cap + daily token cap + human-only-PTY guard + per-key ask-rate ceiling. `wait_ms` long-polls up to 120s; on expiry poll the ask endpoint.

> Body parameter

```json
{
  "question": "string",
  "context": "string",
  "wait_ms": 0,
  "include_transcript": true,
  "include_memory": true
}
```

<h3 id="ask-the-session-a-question-(paid-—-spends-tokens)-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|id|path|string|true|none|
|body|body|object|false|none|
|» question|body|string|true|none|
|» context|body|string|false|none|
|» wait_ms|body|integer|false|none|
|» include_transcript|body|boolean|false|none|
|» include_memory|body|boolean|false|none|

> Example responses

> 202 Response

```json
{
  "ask_id": "string",
  "status": "queued",
  "answer": "string",
  "confidence": "string",
  "evidence": [
    "string"
  ],
  "reason": "string",
  "raw_reply": "string",
  "created_at": "string",
  "answered_at": "string"
}
```

<h3 id="ask-the-session-a-question-(paid-—-spends-tokens)-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|202|[Accepted](https://tools.ietf.org/html/rfc7231#section-6.3.3)|Ask created (answer inline when the long-poll caught it)|Inline|
|400|[Bad Request](https://tools.ietf.org/html/rfc7231#section-6.5.1)|Invalid body|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing/invalid api key|Inline|
|403|[Forbidden](https://tools.ietf.org/html/rfc7231#section-6.5.3)|Key lacks the ext:ask scope|Inline|
|404|[Not Found](https://tools.ietf.org/html/rfc7231#section-6.5.4)|No such session|Inline|
|409|[Conflict](https://tools.ietf.org/html/rfc7231#section-6.5.8)|No stream-json ask session for this project_dir|Inline|

<h3 id="ask-the-session-a-question-(paid-—-spends-tokens)-responseschema">Response Schema</h3>

Status Code **202**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» ask_id|string|true|none|none|
|» status|string|true|none|none|
|» answer|string¦null|true|none|none|
|» confidence|string¦null|true|none|none|
|» evidence|[string]¦null|true|none|none|
|» reason|string¦null|true|none|Why a non-answered ask ended that way — e.g. over_daily_cost_cap, over_daily_token_cap, over_ask_rate, automation_blocked_on_pty:external-ask (governedAutomationPtyGate -- an external actor is never eligible to drive a pty-interactive session), session_offline, ask_timeout.|
|» raw_reply|string¦null|true|none|none|
|» created_at|string|true|none|none|
|» answered_at|string¦null|true|none|none|

#### Enumerated Values

|Property|Value|
|---|---|
|status|queued|
|status|dispatched|
|status|answered|
|status|timeout|
|status|skipped|
|status|failed|

Status Code **400**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

Status Code **403**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

Status Code **404**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

Status Code **409**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
apiKeyAuth
</aside>

## Start an existing offline session (requires ext:read + explicit ext:launch)

> Code samples

```shell
# You can also use wget
curl -X POST https://app.remo-code.com/api/ext/sessions/{id}/launch \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript

const headers = {
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/ext/sessions/{id}/launch',
{
  method: 'POST',

  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`POST /api/ext/sessions/{id}/launch`

Launches the session's runner on its supervisor through the shared machine-caller primitive: the automation kill switch is consulted first and again immediately before the send, the supervisor is pinned by the session's hostname, and the concurrency slot is reserved atomically. No body: no prompt, path, branch or CLI kind is accepted. The `ext:launch` scope is EXPLICIT-only (a legacy NULL-scope key never has it). Audited as `ext_launch` with actor `external-launch`.

<h3 id="start-an-existing-offline-session-(requires-ext:read-+-explicit-ext:launch)-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|id|path|string|true|none|

> Example responses

> 202 Response

```json
{
  "launching": true,
  "run_id": "string"
}
```

<h3 id="start-an-existing-offline-session-(requires-ext:read-+-explicit-ext:launch)-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|202|[Accepted](https://tools.ietf.org/html/rfc7231#section-6.3.3)|Launch dispatched to the supervisor|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing/invalid api key|Inline|
|403|[Forbidden](https://tools.ietf.org/html/rfc7231#section-6.5.3)|Key lacks ext:read or an explicit ext:launch|Inline|
|404|[Not Found](https://tools.ietf.org/html/rfc7231#section-6.5.4)|No such session for this key's user|Inline|
|409|[Conflict](https://tools.ietf.org/html/rfc7231#section-6.5.8)|Refused (already online, orchestrator, no supervisor, ambiguous supervisor, no project dir, automation halted, supervisor too old for an additional session)|Inline|
|429|[Too Many Requests](https://tools.ietf.org/html/rfc6585#section-4)|Supervisor concurrency cap reached, or the /api/ext rate limit (30/min)|Inline|
|500|[Internal Server Error](https://tools.ietf.org/html/rfc7231#section-6.6.1)|Internal error|Inline|
|503|[Service Unavailable](https://tools.ietf.org/html/rfc7231#section-6.6.4)|The session.start could not be sent to the supervisor|Inline|

<h3 id="start-an-existing-offline-session-(requires-ext:read-+-explicit-ext:launch)-responseschema">Response Schema</h3>

Status Code **202**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» launching|boolean|true|none|none|
|» run_id|string|true|none|none|

#### Enumerated Values

|Property|Value|
|---|---|
|launching|true|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

Status Code **403**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» required|string|true|none|none|

#### Enumerated Values

|Property|Value|
|---|---|
|error|insufficient_scope|
|required|ext:read|
|required|ext:launch|

Status Code **404**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

Status Code **409**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» scope|string|false|none|automation_halted only: global | user | session|
|» detail|string|false|none|none|

#### Enumerated Values

|Property|Value|
|---|---|
|error|already_online|
|error|use_orchestrator_start|
|error|supervisor_offline|
|error|supervisor_ambiguous|
|error|no_project_dir|
|error|automation_halted|
|error|session_handle_unsupported|

Status Code **429**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» running|integer|false|none|none|
|» cap|integer|false|none|none|

Status Code **500**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

Status Code **503**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
apiKeyAuth
</aside>

## Stop a session, keeping its row (requires ext:read + explicit ext:launch)

> Code samples

```shell
# You can also use wget
curl -X POST https://app.remo-code.com/api/ext/sessions/{id}/stop \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript

const headers = {
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/ext/sessions/{id}/stop',
{
  method: 'POST',

  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`POST /api/ext/sessions/{id}/stop`

The human Disconnect, shared: shutdown sent to the runner, open runs ended with the user-disconnect reason (so the orphan-resume path never restarts it), status offline, row kept. Idempotent. Never blocked by the automation kill switch. Audited as `ext_stop` with actor `external-launch`.

<h3 id="stop-a-session,-keeping-its-row-(requires-ext:read-+-explicit-ext:launch)-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|id|path|string|true|none|

> Example responses

> 200 Response

```json
{
  "stopped": true,
  "already_offline": true
}
```

<h3 id="stop-a-session,-keeping-its-row-(requires-ext:read-+-explicit-ext:launch)-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|Stopped; `already_offline` is true when there was nothing to stop|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing/invalid api key|Inline|
|403|[Forbidden](https://tools.ietf.org/html/rfc7231#section-6.5.3)|Key lacks ext:read or an explicit ext:launch|Inline|
|404|[Not Found](https://tools.ietf.org/html/rfc7231#section-6.5.4)|No such session for this key's user|Inline|
|409|[Conflict](https://tools.ietf.org/html/rfc7231#section-6.5.8)|Orchestrator session (use POST /api/orchestrator/start)|Inline|

<h3 id="stop-a-session,-keeping-its-row-(requires-ext:read-+-explicit-ext:launch)-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» stopped|boolean|true|none|none|
|» already_offline|boolean|false|none|none|

#### Enumerated Values

|Property|Value|
|---|---|
|stopped|true|
|already_offline|true|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

Status Code **403**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» required|string|true|none|none|

#### Enumerated Values

|Property|Value|
|---|---|
|error|insufficient_scope|
|required|ext:read|
|required|ext:launch|

Status Code **404**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

Status Code **409**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

#### Enumerated Values

|Property|Value|
|---|---|
|error|use_orchestrator_start|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
apiKeyAuth
</aside>

## Poll an ask (no new tokens)

> Code samples

```shell
# You can also use wget
curl -X GET https://app.remo-code.com/api/ext/sessions/{id}/ask/{ask_id} \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript

const headers = {
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/ext/sessions/{id}/ask/{ask_id}',
{
  method: 'GET',

  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`GET /api/ext/sessions/{id}/ask/{ask_id}`

<h3 id="poll-an-ask-(no-new-tokens)-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|id|path|string|true|none|
|ask_id|path|string|true|none|

> Example responses

> 200 Response

```json
{
  "ask_id": "string",
  "status": "queued",
  "answer": "string",
  "confidence": "string",
  "evidence": [
    "string"
  ],
  "reason": "string",
  "raw_reply": "string",
  "created_at": "string",
  "answered_at": "string"
}
```

<h3 id="poll-an-ask-(no-new-tokens)-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|Ask|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing/invalid api key|Inline|
|404|[Not Found](https://tools.ietf.org/html/rfc7231#section-6.5.4)|No such ask|Inline|

<h3 id="poll-an-ask-(no-new-tokens)-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» ask_id|string|true|none|none|
|» status|string|true|none|none|
|» answer|string¦null|true|none|none|
|» confidence|string¦null|true|none|none|
|» evidence|[string]¦null|true|none|none|
|» reason|string¦null|true|none|Why a non-answered ask ended that way — e.g. over_daily_cost_cap, over_daily_token_cap, over_ask_rate, automation_blocked_on_pty:external-ask (governedAutomationPtyGate -- an external actor is never eligible to drive a pty-interactive session), session_offline, ask_timeout.|
|» raw_reply|string¦null|true|none|none|
|» created_at|string|true|none|none|
|» answered_at|string¦null|true|none|none|

#### Enumerated Values

|Property|Value|
|---|---|
|status|queued|
|status|dispatched|
|status|answered|
|status|timeout|
|status|skipped|
|status|failed|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

Status Code **404**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
apiKeyAuth
</aside>

## Inbound client request → repo agent → QC → GATED publish (PAID — writes code)

> Code samples

```shell
# You can also use wget
curl -X POST https://app.remo-code.com/api/ext/work \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript
const inputBody = '{
  "repo": "string",
  "site": "string",
  "request_text": "string",
  "source": {
    "kind": "email",
    "from": "string",
    "subject": "string",
    "message_id": "string"
  },
  "wait_ms": 0
}';
const headers = {
  'Content-Type':'application/json',
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/ext/work',
{
  method: 'POST',
  body: inputBody,
  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`POST /api/ext/work`

Points an UNTRUSTED inbound client email at the repo's stream-json session. THE AGENT PROPOSES, THE HUB DISPOSES: the agent's authority ends at a pushed `work/<id>` branch (it has no deploy credentials and is not even told whether the site auto-publishes). The HUB then verifies the branch diff touches ONLY `work_sites.site_dir`, runs the build itself, probes the site over real HTTPS, and performs the merge + deploy itself — only when the site carries `auto_publish=true`. Entry containment (all default-OFF): the repo must be in `work_repo_allowlist` (403 otherwise — no dispatch, no spend); the site must exist in `work_sites`; `source.from` must match that site's `client_emails` (403 `unknown_sender`). Rides the non-bypassable daily cost + token caps, the human-only-PTY guard, and a per-user work-rate ceiling (REMO_WORK_MAX_PER_HOUR, default 4).

> Body parameter

```json
{
  "repo": "string",
  "site": "string",
  "request_text": "string",
  "source": {
    "kind": "email",
    "from": "string",
    "subject": "string",
    "message_id": "string"
  },
  "wait_ms": 0
}
```

<h3 id="inbound-client-request-→-repo-agent-→-qc-→-gated-publish-(paid-—-writes-code)-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|body|body|object|false|none|
|» repo|body|string|true|none|
|» site|body|string|true|none|
|» request_text|body|string|true|none|
|» source|body|object|true|none|
|»» kind|body|string|true|none|
|»» from|body|string|true|none|
|»» subject|body|string|false|none|
|»» message_id|body|string|false|none|
|» wait_ms|body|integer|false|none|

#### Enumerated Values

|Parameter|Value|
|---|---|
|»» kind|email|

> Example responses

> 202 Response

```json
{
  "work_id": "string",
  "session_id": "string",
  "status": "queued",
  "summary": "string",
  "branch": "string",
  "files_changed": [
    "string"
  ],
  "commit_shas": [
    "string"
  ],
  "hub_qc": null,
  "agent_self_check": null,
  "deploy_status": "string",
  "diff_url": "string",
  "pr_url": "string",
  "preview_url": "string",
  "published": true,
  "live_url": "string",
  "blocker": "string",
  "reason": "string",
  "auto_publish": true,
  "repo_ident": "string",
  "site_key": "string"
}
```

<h3 id="inbound-client-request-→-repo-agent-→-qc-→-gated-publish-(paid-—-writes-code)-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|202|[Accepted](https://tools.ietf.org/html/rfc7231#section-6.3.3)|Work item created|[ExtWork](#schemaextwork)|
|400|[Bad Request](https://tools.ietf.org/html/rfc7231#section-6.5.1)|Invalid body|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing/invalid api key|Inline|
|403|[Forbidden](https://tools.ietf.org/html/rfc7231#section-6.5.3)|Key lacks the ext:work scope, OR repo_not_allowlisted, OR unknown_site, OR unknown_sender — no dispatch, no spend.|Inline|
|404|[Not Found](https://tools.ietf.org/html/rfc7231#section-6.5.4)|No session for that repo|Inline|
|409|[Conflict](https://tools.ietf.org/html/rfc7231#section-6.5.8)|No stream-json session for this project_dir|Inline|

<h3 id="inbound-client-request-→-repo-agent-→-qc-→-gated-publish-(paid-—-writes-code)-responseschema">Response Schema</h3>

Status Code **400**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

Status Code **403**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

Status Code **404**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

Status Code **409**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
apiKeyAuth
</aside>

## Poll a work item (no new tokens)

> Code samples

```shell
# You can also use wget
curl -X GET https://app.remo-code.com/api/ext/work/{work_id} \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript

const headers = {
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/ext/work/{work_id}',
{
  method: 'GET',

  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`GET /api/ext/work/{work_id}`

<h3 id="poll-a-work-item-(no-new-tokens)-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|work_id|path|string|true|none|

> Example responses

> 200 Response

```json
{
  "work_id": "string",
  "session_id": "string",
  "status": "queued",
  "summary": "string",
  "branch": "string",
  "files_changed": [
    "string"
  ],
  "commit_shas": [
    "string"
  ],
  "hub_qc": null,
  "agent_self_check": null,
  "deploy_status": "string",
  "diff_url": "string",
  "pr_url": "string",
  "preview_url": "string",
  "published": true,
  "live_url": "string",
  "blocker": "string",
  "reason": "string",
  "auto_publish": true,
  "repo_ident": "string",
  "site_key": "string"
}
```

<h3 id="poll-a-work-item-(no-new-tokens)-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|Work item|[ExtWork](#schemaextwork)|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing/invalid api key|Inline|
|404|[Not Found](https://tools.ietf.org/html/rfc7231#section-6.5.4)|No such work item|Inline|

<h3 id="poll-a-work-item-(no-new-tokens)-responseschema">Response Schema</h3>

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

Status Code **404**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
apiKeyAuth
</aside>

<h1 id="remo-code-hub-corch">corch</h1>

## Enroll a github:// repo with the central orchestrator

> Code samples

```shell
# You can also use wget
curl -X POST https://app.remo-code.com/api/corch/projects \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript
const inputBody = '{
  "repo_ident": "string",
  "priority": 0,
  "daily_token_budget": 1,
  "enabled": true,
  "accept_external": true
}';
const headers = {
  'Content-Type':'application/json',
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/corch/projects',
{
  method: 'POST',
  body: inputBody,
  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`POST /api/corch/projects`

> Body parameter

```json
{
  "repo_ident": "string",
  "priority": 0,
  "daily_token_budget": 1,
  "enabled": true,
  "accept_external": true
}
```

<h3 id="enroll-a-github://-repo-with-the-central-orchestrator-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|body|body|object|false|none|
|» repo_ident|body|string|true|none|
|» priority|body|integer|false|none|
|» daily_token_budget|body|integer|false|none|
|» enabled|body|boolean|false|none|
|» accept_external|body|boolean|false|none|

> Example responses

> 200 Response

```json
{
  "project": {
    "id": "string",
    "repo_ident": "string",
    "priority": 0,
    "daily_token_budget": 0,
    "enabled": true,
    "accept_external": true
  },
  "created": false
}
```

<h3 id="enroll-a-github://-repo-with-the-central-orchestrator-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|Already enrolled|Inline|
|201|[Created](https://tools.ietf.org/html/rfc7231#section-6.3.2)|Created|Inline|
|400|[Bad Request](https://tools.ietf.org/html/rfc7231#section-6.5.1)|Invalid body or repo_ident (path_ident_not_supported for path://)|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Not authenticated|Inline|

<h3 id="enroll-a-github://-repo-with-the-central-orchestrator-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» project|[CorchProject](#schemacorchproject)|true|none|none|
|»» id|string|true|none|none|
|»» repo_ident|string|true|none|none|
|»» priority|integer|true|none|none|
|»» daily_token_budget|any|true|none|none|

*anyOf*

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|»»» *anonymous*|number|false|none|none|

*or*

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|»»» *anonymous*|string|false|none|none|

*continued*

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|»» enabled|boolean|true|none|none|
|»» accept_external|boolean|true|none|none|
|» created|boolean|true|none|none|

#### Enumerated Values

|Property|Value|
|---|---|
|created|false|

Status Code **201**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» project|[CorchProject](#schemacorchproject)|true|none|none|
|»» id|string|true|none|none|
|»» repo_ident|string|true|none|none|
|»» priority|integer|true|none|none|
|»» daily_token_budget|any|true|none|none|

*anyOf*

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|»»» *anonymous*|number|false|none|none|

*or*

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|»»» *anonymous*|string|false|none|none|

*continued*

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|»» enabled|boolean|true|none|none|
|»» accept_external|boolean|true|none|none|
|» created|boolean|true|none|none|

#### Enumerated Values

|Property|Value|
|---|---|
|created|true|

Status Code **400**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
bearerAuth
</aside>

## List the caller's enrolled projects

> Code samples

```shell
# You can also use wget
curl -X GET https://app.remo-code.com/api/corch/projects \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript

const headers = {
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/corch/projects',
{
  method: 'GET',

  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`GET /api/corch/projects`

> Example responses

> 200 Response

```json
{
  "projects": [
    {
      "id": "string",
      "repo_ident": "string",
      "priority": 0,
      "daily_token_budget": 0,
      "enabled": true,
      "accept_external": true
    }
  ]
}
```

<h3 id="list-the-caller's-enrolled-projects-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|Projects|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Not authenticated|Inline|

<h3 id="list-the-caller's-enrolled-projects-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» projects|[[CorchProject](#schemacorchproject)]|true|none|none|
|»» id|string|true|none|none|
|»» repo_ident|string|true|none|none|
|»» priority|integer|true|none|none|
|»» daily_token_budget|any|true|none|none|

*anyOf*

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|»»» *anonymous*|number|false|none|none|

*or*

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|»»» *anonymous*|string|false|none|none|

*continued*

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|»» enabled|boolean|true|none|none|
|»» accept_external|boolean|true|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
bearerAuth
</aside>

## Update priority, budget, enabled or accept_external

> Code samples

```shell
# You can also use wget
curl -X PATCH https://app.remo-code.com/api/corch/projects/{id} \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript
const inputBody = '{
  "priority": 0,
  "daily_token_budget": 1,
  "enabled": true,
  "accept_external": true
}';
const headers = {
  'Content-Type':'application/json',
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/corch/projects/{id}',
{
  method: 'PATCH',
  body: inputBody,
  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`PATCH /api/corch/projects/{id}`

> Body parameter

```json
{
  "priority": 0,
  "daily_token_budget": 1,
  "enabled": true,
  "accept_external": true
}
```

<h3 id="update-priority,-budget,-enabled-or-accept_external-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|id|path|string|true|none|
|body|body|object|false|none|
|» priority|body|integer|false|none|
|» daily_token_budget|body|integer|false|none|
|» enabled|body|boolean|false|none|
|» accept_external|body|boolean|false|none|

> Example responses

> 200 Response

```json
{
  "project": {
    "id": "string",
    "repo_ident": "string",
    "priority": 0,
    "daily_token_budget": 0,
    "enabled": true,
    "accept_external": true
  }
}
```

<h3 id="update-priority,-budget,-enabled-or-accept_external-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|Updated|Inline|
|400|[Bad Request](https://tools.ietf.org/html/rfc7231#section-6.5.1)|Invalid body|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Not authenticated|Inline|
|404|[Not Found](https://tools.ietf.org/html/rfc7231#section-6.5.4)|No such project for this user|Inline|

<h3 id="update-priority,-budget,-enabled-or-accept_external-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» project|[CorchProject](#schemacorchproject)|true|none|none|
|»» id|string|true|none|none|
|»» repo_ident|string|true|none|none|
|»» priority|integer|true|none|none|
|»» daily_token_budget|any|true|none|none|

*anyOf*

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|»»» *anonymous*|number|false|none|none|

*or*

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|»»» *anonymous*|string|false|none|none|

*continued*

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|»» enabled|boolean|true|none|none|
|»» accept_external|boolean|true|none|none|

Status Code **400**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

Status Code **404**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
bearerAuth
</aside>

## Enqueue a manual work item (idempotent on source_ref)

> Code samples

```shell
# You can also use wget
curl -X POST https://app.remo-code.com/api/corch/work-items \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript
const inputBody = '{
  "project_id": "405d8375-3514-403b-8c43-83ae74cfe0e9",
  "title": "string",
  "body": "string",
  "priority": 0,
  "source_ref": "string"
}';
const headers = {
  'Content-Type':'application/json',
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/corch/work-items',
{
  method: 'POST',
  body: inputBody,
  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`POST /api/corch/work-items`

> Body parameter

```json
{
  "project_id": "405d8375-3514-403b-8c43-83ae74cfe0e9",
  "title": "string",
  "body": "string",
  "priority": 0,
  "source_ref": "string"
}
```

<h3 id="enqueue-a-manual-work-item-(idempotent-on-source_ref)-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|body|body|object|false|none|
|» project_id|body|string(uuid)|true|none|
|» title|body|string|true|none|
|» body|body|string|false|none|
|» priority|body|integer|false|none|
|» source_ref|body|string|false|none|

> Example responses

> 200 Response

```json
{
  "item": {
    "id": "string",
    "project_id": "string",
    "source": "manual",
    "source_ref": "string",
    "title": "string",
    "status": "queued",
    "wait_reason": "string",
    "attempts": 0,
    "branch": "string"
  },
  "created": false
}
```

<h3 id="enqueue-a-manual-work-item-(idempotent-on-source_ref)-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|Already enqueued|Inline|
|201|[Created](https://tools.ietf.org/html/rfc7231#section-6.3.2)|Created|Inline|
|400|[Bad Request](https://tools.ietf.org/html/rfc7231#section-6.5.1)|Invalid body|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Not authenticated|Inline|
|404|[Not Found](https://tools.ietf.org/html/rfc7231#section-6.5.4)|No such project for this user|Inline|

<h3 id="enqueue-a-manual-work-item-(idempotent-on-source_ref)-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» item|[CorchWorkItem](#schemacorchworkitem)|true|none|none|
|»» id|string|true|none|none|
|»» project_id|string|true|none|none|
|»» source|string|true|none|none|
|»» source_ref|string|true|none|none|
|»» title|string|true|none|none|
|»» status|string|true|none|none|
|»» wait_reason|string¦null|true|none|none|
|»» attempts|integer|true|none|none|
|»» branch|string|true|none|none|
|» created|boolean|true|none|none|

#### Enumerated Values

|Property|Value|
|---|---|
|source|manual|
|source|gsd_console|
|source|aaf|
|source|memlog|
|status|queued|
|status|running|
|status|pr_open|
|status|done|
|status|blocked|
|status|cancelled|
|created|false|

Status Code **201**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» item|[CorchWorkItem](#schemacorchworkitem)|true|none|none|
|»» id|string|true|none|none|
|»» project_id|string|true|none|none|
|»» source|string|true|none|none|
|»» source_ref|string|true|none|none|
|»» title|string|true|none|none|
|»» status|string|true|none|none|
|»» wait_reason|string¦null|true|none|none|
|»» attempts|integer|true|none|none|
|»» branch|string|true|none|none|
|» created|boolean|true|none|none|

#### Enumerated Values

|Property|Value|
|---|---|
|source|manual|
|source|gsd_console|
|source|aaf|
|source|memlog|
|status|queued|
|status|running|
|status|pr_open|
|status|done|
|status|blocked|
|status|cancelled|
|created|true|

Status Code **400**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

Status Code **404**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
bearerAuth
</aside>

## List the caller's work items (limit 200, newest first)

> Code samples

```shell
# You can also use wget
curl -X GET https://app.remo-code.com/api/corch/work-items \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript

const headers = {
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/corch/work-items',
{
  method: 'GET',

  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`GET /api/corch/work-items`

<h3 id="list-the-caller's-work-items-(limit-200,-newest-first)-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|status|query|string|false|none|

#### Enumerated Values

|Parameter|Value|
|---|---|
|status|queued|
|status|running|
|status|pr_open|
|status|done|
|status|blocked|
|status|cancelled|

> Example responses

> 200 Response

```json
{
  "items": [
    {
      "id": "string",
      "project_id": "string",
      "source": "manual",
      "source_ref": "string",
      "title": "string",
      "status": "queued",
      "wait_reason": "string",
      "attempts": 0,
      "branch": "string"
    }
  ]
}
```

<h3 id="list-the-caller's-work-items-(limit-200,-newest-first)-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|Items|Inline|
|400|[Bad Request](https://tools.ietf.org/html/rfc7231#section-6.5.1)|Invalid status|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Not authenticated|Inline|

<h3 id="list-the-caller's-work-items-(limit-200,-newest-first)-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» items|[[CorchWorkItem](#schemacorchworkitem)]|true|none|none|
|»» id|string|true|none|none|
|»» project_id|string|true|none|none|
|»» source|string|true|none|none|
|»» source_ref|string|true|none|none|
|»» title|string|true|none|none|
|»» status|string|true|none|none|
|»» wait_reason|string¦null|true|none|none|
|»» attempts|integer|true|none|none|
|»» branch|string|true|none|none|

#### Enumerated Values

|Property|Value|
|---|---|
|source|manual|
|source|gsd_console|
|source|aaf|
|source|memlog|
|status|queued|
|status|running|
|status|pr_open|
|status|done|
|status|blocked|
|status|cancelled|

Status Code **400**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
bearerAuth
</aside>

## Queue view: projects, items, live runs, quota accounts, pause flag

> Code samples

```shell
# You can also use wget
curl -X GET https://app.remo-code.com/api/corch/queue \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript

const headers = {
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/corch/queue',
{
  method: 'GET',

  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`GET /api/corch/queue`

Read model shared with the `corch_queue` WebSocket event and the Telegram `/queue` summary. Works with REMO_CORCH_ENABLED off (it only reads). Items omit `body`.

> Example responses

> 200 Response

```json
{
  "paused": true,
  "max_concurrent_runs": 0,
  "counts": {
    "property1": 0,
    "property2": 0
  },
  "projects": [
    {
      "id": "string",
      "repo_ident": "string",
      "priority": 0,
      "enabled": true,
      "aaf_provision_status": "string"
    }
  ],
  "items": [
    {
      "id": "string",
      "project_id": "string",
      "repo_ident": "string",
      "title": "string",
      "source": "string",
      "priority": 0,
      "status": "string",
      "wait_reason": "string",
      "not_before": "string",
      "attempts": 0,
      "pr_url": "string",
      "created_at": "string"
    }
  ],
  "live_runs": [
    {
      "id": "string",
      "work_item_id": "string",
      "repo_ident": "string",
      "status": "string",
      "account_slot": "string",
      "supervisor_id": "string",
      "started_at": "string",
      "heartbeat_at": "string",
      "age_seconds": 0
    }
  ],
  "quota_accounts": [
    {
      "account_id": "string",
      "slot": "string",
      "eligible": true,
      "reason": "string",
      "not_before": "string",
      "five_h_pct": 0,
      "seven_d_pct": 0
    }
  ],
  "generated_at": "string"
}
```

<h3 id="queue-view:-projects,-items,-live-runs,-quota-accounts,-pause-flag-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|Snapshot|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Not authenticated|Inline|
|500|[Internal Server Error](https://tools.ietf.org/html/rfc7231#section-6.6.1)|queue_unavailable|Inline|

<h3 id="queue-view:-projects,-items,-live-runs,-quota-accounts,-pause-flag-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» paused|boolean|true|none|none|
|» max_concurrent_runs|integer|true|none|none|
|» counts|object|true|none|none|
|»» **additionalProperties**|integer|false|none|none|
|» projects|[object]|true|none|none|
|»» id|string|true|none|none|
|»» repo_ident|string|true|none|none|
|»» priority|integer|true|none|none|
|»» enabled|boolean|true|none|none|
|»» aaf_provision_status|string|true|none|none|
|» items|[object]|true|none|none|
|»» id|string|true|none|none|
|»» project_id|string|true|none|none|
|»» repo_ident|string|true|none|none|
|»» title|string|true|none|none|
|»» source|string|true|none|none|
|»» priority|integer|true|none|none|
|»» status|string|true|none|none|
|»» wait_reason|string¦null|true|none|none|
|»» not_before|string¦null|true|none|none|
|»» attempts|integer|true|none|none|
|»» pr_url|string¦null|true|none|none|
|»» created_at|string|true|none|none|
|» live_runs|[object]|true|none|none|
|»» id|string|true|none|none|
|»» work_item_id|string|true|none|none|
|»» repo_ident|string|true|none|none|
|»» status|string|true|none|none|
|»» account_slot|string¦null|true|none|none|
|»» supervisor_id|string¦null|true|none|none|
|»» started_at|string|true|none|none|
|»» heartbeat_at|string|true|none|none|
|»» age_seconds|integer|true|none|none|
|» quota_accounts|[object]|true|none|none|
|»» account_id|string|true|none|none|
|»» slot|string¦null|true|none|none|
|»» eligible|boolean|true|none|none|
|»» reason|string¦null|true|none|none|
|»» not_before|string¦null|true|none|none|
|»» five_h_pct|number¦null|true|none|none|
|»» seven_d_pct|number¦null|true|none|none|
|» generated_at|string|true|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

Status Code **500**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
bearerAuth
</aside>

## Pause or resume dispatch; set the concurrent-run cap

> Code samples

```shell
# You can also use wget
curl -X PATCH https://app.remo-code.com/api/corch/settings \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript
const inputBody = '{
  "paused": true,
  "max_concurrent_runs": 1
}';
const headers = {
  'Content-Type':'application/json',
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/corch/settings',
{
  method: 'PATCH',
  body: inputBody,
  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`PATCH /api/corch/settings`

`paused: true` stops NEW dispatch (live runs continue); it is distinct from the automation kill switch. `paused: false` triggers one evaluation (a no-op with the flag off).

> Body parameter

```json
{
  "paused": true,
  "max_concurrent_runs": 1
}
```

<h3 id="pause-or-resume-dispatch;-set-the-concurrent-run-cap-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|body|body|object|false|none|
|» paused|body|boolean|false|none|
|» max_concurrent_runs|body|integer|false|none|

> Example responses

> 200 Response

```json
{
  "settings": {
    "corch_paused": true,
    "corch_max_concurrent_runs": 0
  }
}
```

<h3 id="pause-or-resume-dispatch;-set-the-concurrent-run-cap-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|Updated|Inline|
|400|[Bad Request](https://tools.ietf.org/html/rfc7231#section-6.5.1)|Invalid or empty body|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Not authenticated|Inline|

<h3 id="pause-or-resume-dispatch;-set-the-concurrent-run-cap-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» settings|object|true|none|none|
|»» corch_paused|boolean|true|none|none|
|»» corch_max_concurrent_runs|integer|true|none|none|

Status Code **400**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
bearerAuth
</aside>

## Change a work item's priority

> Code samples

```shell
# You can also use wget
curl -X PATCH https://app.remo-code.com/api/corch/work-items/{id} \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript
const inputBody = '{
  "priority": 0
}';
const headers = {
  'Content-Type':'application/json',
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/corch/work-items/{id}',
{
  method: 'PATCH',
  body: inputBody,
  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`PATCH /api/corch/work-items/{id}`

> Body parameter

```json
{
  "priority": 0
}
```

<h3 id="change-a-work-item's-priority-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|id|path|string|true|none|
|body|body|object|false|none|
|» priority|body|integer|true|none|

> Example responses

> 200 Response

```json
{
  "item": {
    "id": "string",
    "project_id": "string",
    "source": "manual",
    "source_ref": "string",
    "title": "string",
    "status": "queued",
    "wait_reason": "string",
    "attempts": 0,
    "branch": "string"
  }
}
```

<h3 id="change-a-work-item's-priority-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|Updated|Inline|
|400|[Bad Request](https://tools.ietf.org/html/rfc7231#section-6.5.1)|Invalid body|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Not authenticated|Inline|
|404|[Not Found](https://tools.ietf.org/html/rfc7231#section-6.5.4)|No such item for this user|Inline|

<h3 id="change-a-work-item's-priority-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» item|[CorchWorkItem](#schemacorchworkitem)|true|none|none|
|»» id|string|true|none|none|
|»» project_id|string|true|none|none|
|»» source|string|true|none|none|
|»» source_ref|string|true|none|none|
|»» title|string|true|none|none|
|»» status|string|true|none|none|
|»» wait_reason|string¦null|true|none|none|
|»» attempts|integer|true|none|none|
|»» branch|string|true|none|none|

#### Enumerated Values

|Property|Value|
|---|---|
|source|manual|
|source|gsd_console|
|source|aaf|
|source|memlog|
|status|queued|
|status|running|
|status|pr_open|
|status|done|
|status|blocked|
|status|cancelled|

Status Code **400**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

Status Code **404**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
bearerAuth
</aside>

## Cancel a queued work item (any other state is 409)

> Code samples

```shell
# You can also use wget
curl -X POST https://app.remo-code.com/api/corch/work-items/{id}/cancel \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript

const headers = {
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/corch/work-items/{id}/cancel',
{
  method: 'POST',

  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`POST /api/corch/work-items/{id}/cancel`

<h3 id="cancel-a-queued-work-item-(any-other-state-is-409)-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|id|path|string|true|none|

> Example responses

> 200 Response

```json
{
  "item": {
    "id": "string",
    "project_id": "string",
    "source": "manual",
    "source_ref": "string",
    "title": "string",
    "status": "queued",
    "wait_reason": "string",
    "attempts": 0,
    "branch": "string"
  }
}
```

<h3 id="cancel-a-queued-work-item-(any-other-state-is-409)-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|Cancelled (terminal)|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Not authenticated|Inline|
|404|[Not Found](https://tools.ietf.org/html/rfc7231#section-6.5.4)|No such item for this user|Inline|
|409|[Conflict](https://tools.ietf.org/html/rfc7231#section-6.5.8)|not_cancellable: the item is not queued|Inline|

<h3 id="cancel-a-queued-work-item-(any-other-state-is-409)-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» item|[CorchWorkItem](#schemacorchworkitem)|true|none|none|
|»» id|string|true|none|none|
|»» project_id|string|true|none|none|
|»» source|string|true|none|none|
|»» source_ref|string|true|none|none|
|»» title|string|true|none|none|
|»» status|string|true|none|none|
|»» wait_reason|string¦null|true|none|none|
|»» attempts|integer|true|none|none|
|»» branch|string|true|none|none|

#### Enumerated Values

|Property|Value|
|---|---|
|source|manual|
|source|gsd_console|
|source|aaf|
|source|memlog|
|status|queued|
|status|running|
|status|pr_open|
|status|done|
|status|blocked|
|status|cancelled|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

Status Code **404**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

Status Code **409**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
bearerAuth
</aside>

## External enqueue of a work item (EXPLICIT ext:corch scope)

> Code samples

```shell
# You can also use wget
curl -X POST https://app.remo-code.com/api/ext/corch/work-items \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript
const inputBody = '{
  "repo_ident": "string",
  "source": "aaf",
  "source_ref": "string",
  "title": "string",
  "body": "string",
  "priority": 0
}';
const headers = {
  'Content-Type':'application/json',
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/ext/corch/work-items',
{
  method: 'POST',
  body: inputBody,
  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`POST /api/ext/corch/work-items`

Enqueues a work item for an enrolled project that has `accept_external=true` and `enabled=true`. The key needs the EXPLICIT `ext:corch` scope (a NULL-scopes key is refused). Idempotent on `(source, source_ref)`. Nothing runs unless REMO_CORCH_ENABLED is on.

> Body parameter

```json
{
  "repo_ident": "string",
  "source": "aaf",
  "source_ref": "string",
  "title": "string",
  "body": "string",
  "priority": 0
}
```

<h3 id="external-enqueue-of-a-work-item-(explicit-ext:corch-scope)-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|body|body|object|false|none|
|» repo_ident|body|string|true|none|
|» source|body|string|true|none|
|» source_ref|body|string|true|none|
|» title|body|string|true|none|
|» body|body|string|false|none|
|» priority|body|integer|false|none|

#### Enumerated Values

|Parameter|Value|
|---|---|
|» source|aaf|
|» source|memlog|
|» source|manual|

> Example responses

> 200 Response

```json
{
  "item": {
    "id": "string",
    "project_id": "string",
    "source": "manual",
    "source_ref": "string",
    "title": "string",
    "status": "queued",
    "wait_reason": "string",
    "attempts": 0,
    "branch": "string"
  },
  "created": false
}
```

<h3 id="external-enqueue-of-a-work-item-(explicit-ext:corch-scope)-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|Already enqueued|Inline|
|201|[Created](https://tools.ietf.org/html/rfc7231#section-6.3.2)|Created|Inline|
|400|[Bad Request](https://tools.ietf.org/html/rfc7231#section-6.5.1)|Invalid body|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing/invalid api key|Inline|
|403|[Forbidden](https://tools.ietf.org/html/rfc7231#section-6.5.3)|Key lacks the explicit ext:corch scope, OR project_not_accepting|Inline|

<h3 id="external-enqueue-of-a-work-item-(explicit-ext:corch-scope)-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» item|[CorchWorkItem](#schemacorchworkitem)|true|none|none|
|»» id|string|true|none|none|
|»» project_id|string|true|none|none|
|»» source|string|true|none|none|
|»» source_ref|string|true|none|none|
|»» title|string|true|none|none|
|»» status|string|true|none|none|
|»» wait_reason|string¦null|true|none|none|
|»» attempts|integer|true|none|none|
|»» branch|string|true|none|none|
|» created|boolean|true|none|none|

#### Enumerated Values

|Property|Value|
|---|---|
|source|manual|
|source|gsd_console|
|source|aaf|
|source|memlog|
|status|queued|
|status|running|
|status|pr_open|
|status|done|
|status|blocked|
|status|cancelled|
|created|false|

Status Code **201**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» item|[CorchWorkItem](#schemacorchworkitem)|true|none|none|
|»» id|string|true|none|none|
|»» project_id|string|true|none|none|
|»» source|string|true|none|none|
|»» source_ref|string|true|none|none|
|»» title|string|true|none|none|
|»» status|string|true|none|none|
|»» wait_reason|string¦null|true|none|none|
|»» attempts|integer|true|none|none|
|»» branch|string|true|none|none|
|» created|boolean|true|none|none|

#### Enumerated Values

|Property|Value|
|---|---|
|source|manual|
|source|gsd_console|
|source|aaf|
|source|memlog|
|status|queued|
|status|running|
|status|pr_open|
|status|done|
|status|blocked|
|status|cancelled|
|created|true|

Status Code **400**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

Status Code **403**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» detail|string|false|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
apiKeyAuth
</aside>

## Publish a CUG usage-snapshot v1 (EXPLICIT quota:publish scope)

> Code samples

```shell
# You can also use wget
curl -X POST https://app.remo-code.com/api/quota/snapshot \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript
const inputBody = '{
  "schema": 1,
  "publisher": "cug",
  "generated_at": "2019-08-24T14:15:22Z",
  "poll_interval_secs": 1,
  "accounts": [
    {
      "account_id": "string",
      "slot": "string",
      "five_h_pct": 0,
      "seven_d_pct": 0,
      "resets_5h": "2019-08-24T14:15:22Z",
      "resets_7d": "2019-08-24T14:15:22Z",
      "fetched_at": "2019-08-24T14:15:22Z",
      "source": "string",
      "enabled": true,
      "blocked": true,
      "current": true
    }
  ]
}';
const headers = {
  'Content-Type':'application/json',
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/quota/snapshot',
{
  method: 'POST',
  body: inputBody,
  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`POST /api/quota/snapshot`

Upserts one row per `(key owner, account_id)` into `corch_quota_accounts`. The body is strict at both levels: `email`, `label` and any unknown key are a 400 and write nothing. Body cap 64 KiB (413), at most 32 accounts. The user is always the key owner. A successful POST triggers one dispatcher evaluation when REMO_CORCH_ENABLED is on (none when off).

> Body parameter

```json
{
  "schema": 1,
  "publisher": "cug",
  "generated_at": "2019-08-24T14:15:22Z",
  "poll_interval_secs": 1,
  "accounts": [
    {
      "account_id": "string",
      "slot": "string",
      "five_h_pct": 0,
      "seven_d_pct": 0,
      "resets_5h": "2019-08-24T14:15:22Z",
      "resets_7d": "2019-08-24T14:15:22Z",
      "fetched_at": "2019-08-24T14:15:22Z",
      "source": "string",
      "enabled": true,
      "blocked": true,
      "current": true
    }
  ]
}
```

<h3 id="publish-a-cug-usage-snapshot-v1-(explicit-quota:publish-scope)-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|body|body|object|false|none|
|» schema|body|number|true|none|
|» publisher|body|string|true|none|
|» generated_at|body|string(date-time)|true|none|
|» poll_interval_secs|body|integer|true|none|
|» accounts|body|[[QuotaSnapshotAccount](#schemaquotasnapshotaccount)]|true|none|
|»» account_id|body|string|true|none|
|»» slot|body|any|true|none|
|»»» *anonymous*|body|string|false|none|
|»»» *anonymous*|body|integer|false|none|
|»»» *anonymous*|body|any|false|none|
|»» five_h_pct|body|number¦null|true|none|
|»» seven_d_pct|body|number¦null|true|none|
|»» resets_5h|body|string(date-time)¦null|true|none|
|»» resets_7d|body|string(date-time)¦null|true|none|
|»» fetched_at|body|string(date-time)¦null|true|none|
|»» source|body|string|true|none|
|»» enabled|body|boolean|true|none|
|»» blocked|body|boolean|true|none|
|»» current|body|boolean|true|none|

#### Enumerated Values

|Parameter|Value|
|---|---|
|» schema|1|
|» publisher|cug|

> Example responses

> 200 Response

```json
{
  "ok": true,
  "accepted": 0
}
```

<h3 id="publish-a-cug-usage-snapshot-v1-(explicit-quota:publish-scope)-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|Stored|Inline|
|400|[Bad Request](https://tools.ietf.org/html/rfc7231#section-6.5.1)|invalid_snapshot (no value echoed)|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing/unknown api key|Inline|
|403|[Forbidden](https://tools.ietf.org/html/rfc7231#section-6.5.3)|Key lacks the explicit quota:publish scope|Inline|
|413|[Payload Too Large](https://tools.ietf.org/html/rfc7231#section-6.5.11)|Body over 64 KiB|Inline|
|429|[Too Many Requests](https://tools.ietf.org/html/rfc6585#section-4)|Rate limited|Inline|

<h3 id="publish-a-cug-usage-snapshot-v1-(explicit-quota:publish-scope)-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» ok|boolean|true|none|none|
|» accepted|integer|true|none|none|

#### Enumerated Values

|Property|Value|
|---|---|
|ok|true|

Status Code **400**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **403**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» required|string|true|none|none|

Status Code **413**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **429**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
apiKeyAuth
</aside>

## Per-account quota eligibility for the key owner (EXPLICIT quota:read scope)

> Code samples

```shell
# You can also use wget
curl -X GET https://app.remo-code.com/api/quota/snapshot \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript

const headers = {
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/quota/snapshot',
{
  method: 'GET',

  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`GET /api/quota/snapshot`

Returns the owner's stored readings with the fail-closed eligibility verdict (`eligible`, `reason` = `quota:<reason>`, `not_before`) computed by the same rules the dispatcher uses. No email or label field exists.

> Example responses

> 200 Response

```json
{
  "ceiling_pct": 0,
  "accounts": [
    {
      "account_id": "string",
      "slot": "string",
      "eligible": true,
      "reason": "string",
      "not_before": "string",
      "five_h_pct": 0,
      "seven_d_pct": 0,
      "resets_5h": "string",
      "resets_7d": "string",
      "fetched_at": "string",
      "source": "string",
      "received_at": "string",
      "blocked_until": "string"
    }
  ]
}
```

<h3 id="per-account-quota-eligibility-for-the-key-owner-(explicit-quota:read-scope)-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|Accounts|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing/unknown api key|Inline|
|403|[Forbidden](https://tools.ietf.org/html/rfc7231#section-6.5.3)|Key lacks the explicit quota:read scope|Inline|
|429|[Too Many Requests](https://tools.ietf.org/html/rfc6585#section-4)|Rate limited|Inline|
|500|[Internal Server Error](https://tools.ietf.org/html/rfc7231#section-6.6.1)|quota_ceiling_invalid|Inline|

<h3 id="per-account-quota-eligibility-for-the-key-owner-(explicit-quota:read-scope)-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» ceiling_pct|number|true|none|none|
|» accounts|[object]|true|none|none|
|»» account_id|string|true|none|none|
|»» slot|string¦null|true|none|none|
|»» eligible|boolean|true|none|none|
|»» reason|string¦null|true|none|none|
|»» not_before|string¦null|true|none|none|
|»» five_h_pct|number¦null|true|none|none|
|»» seven_d_pct|number¦null|true|none|none|
|»» resets_5h|string¦null|true|none|none|
|»» resets_7d|string¦null|true|none|none|
|»» fetched_at|string¦null|true|none|none|
|»» source|string|true|none|none|
|»» received_at|string|true|none|none|
|»» blocked_until|string¦null|true|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **403**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» required|string|true|none|none|

Status Code **429**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **500**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
apiKeyAuth
</aside>

## AgentAutofix PR-outcome event (timestamped HMAC; no cookie or api key)

> Code samples

```shell
# You can also use wget
curl -X POST https://app.remo-code.com/api/corch-events/aaf \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript
const inputBody = '{
  "event_id": "string",
  "event": "pr.merged",
  "repo": "string",
  "pr_number": 0,
  "head_ref": "string",
  "merged_sha": "string",
  "occurred_at": "string"
}';
const headers = {
  'Content-Type':'application/json',
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/corch-events/aaf',
{
  method: 'POST',
  body: inputBody,
  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`POST /api/corch-events/aaf`

CORCH-08 receiver for events signed by AgentAutofix (`X-ZeroExposure-Timestamp`, `X-ZeroExposure-Signature: sha256=HMAC-SHA256(secret, ts + "." + rawBody)`, optional `X-ZeroExposure-Event-Id`). Raw body is read before any parse; the signature is compared in constant time; a timestamp more than 5 minutes off is rejected; every credential failure is the same 401. `pr.merged` marks the item done, `pr.closed` (unmerged) blocks it, `pr.failed` blocks it and sends one owner notification. An unknown or terminal item and a replayed `event_id` are 200 with no change. 503 until REMO_CORCH_AAF_EVENT_SECRET is set.

> Body parameter

```json
{
  "event_id": "string",
  "event": "pr.merged",
  "repo": "string",
  "pr_number": 0,
  "head_ref": "string",
  "merged_sha": "string",
  "occurred_at": "string"
}
```

<h3 id="agentautofix-pr-outcome-event-(timestamped-hmac;-no-cookie-or-api-key)-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|body|body|object|false|none|
|» event_id|body|string|true|none|
|» event|body|string|true|none|
|» repo|body|string|true|none|
|» pr_number|body|integer|false|none|
|» head_ref|body|string|true|none|
|» merged_sha|body|string|false|none|
|» occurred_at|body|string|false|none|

#### Enumerated Values

|Parameter|Value|
|---|---|
|» event|pr.merged|
|» event|pr.closed|
|» event|pr.failed|

> Example responses

> 200 Response

```json
{
  "ok": true,
  "status": "applied"
}
```

<h3 id="agentautofix-pr-outcome-event-(timestamped-hmac;-no-cookie-or-api-key)-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|Handled|Inline|
|400|[Bad Request](https://tools.ietf.org/html/rfc7231#section-6.5.1)|bad_request (no value echoed)|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|unauthorized (uniform: bad or missing signature, stale timestamp)|Inline|
|413|[Payload Too Large](https://tools.ietf.org/html/rfc7231#section-6.5.11)|Body over 16 KiB|Inline|
|429|[Too Many Requests](https://tools.ietf.org/html/rfc6585#section-4)|Rate limited|Inline|
|503|[Service Unavailable](https://tools.ietf.org/html/rfc7231#section-6.6.4)|not_configured (secret unset; nothing recorded) or notification_pending (a pr.failed owner notification was not delivered; the transition is applied, retry the same event_id)|Inline|

<h3 id="agentautofix-pr-outcome-event-(timestamped-hmac;-no-cookie-or-api-key)-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» ok|boolean|true|none|none|
|» status|string|true|none|none|

#### Enumerated Values

|Property|Value|
|---|---|
|ok|true|
|status|applied|
|status|duplicate|
|status|ignored|

Status Code **400**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **413**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **429**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

Status Code **503**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
apiKeyAuth
</aside>

<h1 id="remo-code-hub-chat">chat</h1>

## List the owner's sessions (optionally by project_dir)

> Code samples

```shell
# You can also use wget
curl -X GET https://app.remo-code.com/api/chat/sessions \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript

const headers = {
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/chat/sessions',
{
  method: 'GET',

  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`GET /api/chat/sessions`

<h3 id="list-the-owner's-sessions-(optionally-by-project_dir)-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|project_dir|query|string|false|none|

> Example responses

> 200 Response

```json
{
  "sessions": [
    {
      "id": "string",
      "name": "string",
      "status": "string",
      "project_dir": "string",
      "online": true
    }
  ]
}
```

<h3 id="list-the-owner's-sessions-(optionally-by-project_dir)-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|Sessions|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing/invalid api key|Inline|
|403|[Forbidden](https://tools.ietf.org/html/rfc7231#section-6.5.3)|Key lacks the explicit chat:session scope|Inline|

<h3 id="list-the-owner's-sessions-(optionally-by-project_dir)-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» sessions|[object]|true|none|none|
|»» id|string|true|none|none|
|»» name|string|true|none|none|
|»» status|string|true|none|none|
|»» project_dir|string¦null|true|none|none|
|»» online|boolean|true|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» reason|string|false|none|none|
|» detail|string|false|none|none|

Status Code **403**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» reason|string|false|none|none|
|» detail|string|false|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
apiKeyAuth
</aside>

## Persisted history (web ChatMessage shape)

> Code samples

```shell
# You can also use wget
curl -X GET https://app.remo-code.com/api/chat/sessions/{id}/messages \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript

const headers = {
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/chat/sessions/{id}/messages',
{
  method: 'GET',

  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`GET /api/chat/sessions/{id}/messages`

<h3 id="persisted-history-(web-chatmessage-shape)-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|id|path|string|true|none|
|limit|query|string|false|none|

> Example responses

> 200 Response

```json
{
  "messages": [
    {
      "id": "string",
      "session_id": "string",
      "role": "string",
      "content": "string",
      "status": "string",
      "created_at": "string"
    }
  ]
}
```

<h3 id="persisted-history-(web-chatmessage-shape)-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|Messages, oldest first|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing/invalid api key|Inline|
|403|[Forbidden](https://tools.ietf.org/html/rfc7231#section-6.5.3)|Key lacks the explicit chat:session scope|Inline|
|404|[Not Found](https://tools.ietf.org/html/rfc7231#section-6.5.4)|No such session for this user|Inline|

<h3 id="persisted-history-(web-chatmessage-shape)-responseschema">Response Schema</h3>

Status Code **200**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» messages|[object]|true|none|none|
|»» id|string|true|none|none|
|»» session_id|string|true|none|none|
|»» role|string|true|none|none|
|»» content|string|true|none|none|
|»» status|string|true|none|none|
|»» created_at|string|true|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» reason|string|false|none|none|
|» detail|string|false|none|none|

Status Code **403**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» reason|string|false|none|none|
|» detail|string|false|none|none|

Status Code **404**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» reason|string|false|none|none|
|» detail|string|false|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
apiKeyAuth
</aside>

## Send a user message into the live session

> Code samples

```shell
# You can also use wget
curl -X POST https://app.remo-code.com/api/chat/sessions/{id}/messages \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript
const inputBody = '{
  "content": "string",
  "id": "497f6eca-6276-4993-bfeb-53cbbbba6f08",
  "images": [
    {
      "media_type": "string",
      "data": "string"
    }
  ]
}';
const headers = {
  'Content-Type':'application/json',
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/chat/sessions/{id}/messages',
{
  method: 'POST',
  body: inputBody,
  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`POST /api/chat/sessions/{id}/messages`

> Body parameter

```json
{
  "content": "string",
  "id": "497f6eca-6276-4993-bfeb-53cbbbba6f08",
  "images": [
    {
      "media_type": "string",
      "data": "string"
    }
  ]
}
```

<h3 id="send-a-user-message-into-the-live-session-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|id|path|string|true|none|
|body|body|object|false|none|
|» content|body|string|true|none|
|» id|body|string(uuid)|false|none|
|» images|body|[object]|false|none|
|»» media_type|body|string|true|none|
|»» data|body|string|true|none|

> Example responses

> 202 Response

```json
{
  "id": "string",
  "client_id": "string"
}
```

<h3 id="send-a-user-message-into-the-live-session-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|202|[Accepted](https://tools.ietf.org/html/rfc7231#section-6.3.3)|Accepted|Inline|
|400|[Bad Request](https://tools.ietf.org/html/rfc7231#section-6.5.1)|Invalid input|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing/invalid api key|Inline|
|402|[Payment Required](https://tools.ietf.org/html/rfc7231#section-6.5.2)|License inactive|Inline|
|403|[Forbidden](https://tools.ietf.org/html/rfc7231#section-6.5.3)|Key lacks the explicit chat:session scope|Inline|
|404|[Not Found](https://tools.ietf.org/html/rfc7231#section-6.5.4)|No such session for this user|Inline|
|409|[Conflict](https://tools.ietf.org/html/rfc7231#section-6.5.8)|Refused: session_offline | automation_blocked_on_pty:external-chat | scheduled_run_active | cloud_session_unsupported|Inline|
|413|[Payload Too Large](https://tools.ietf.org/html/rfc7231#section-6.5.11)|Body too large|Inline|
|429|[Too Many Requests](https://tools.ietf.org/html/rfc6585#section-4)|Refused by threshold / daily cost cap / daily token cap|Inline|

<h3 id="send-a-user-message-into-the-live-session-responseschema">Response Schema</h3>

Status Code **202**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» id|string|true|none|none|
|» client_id|string|true|none|none|

Status Code **400**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» reason|string|false|none|none|
|» detail|string|false|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» reason|string|false|none|none|
|» detail|string|false|none|none|

Status Code **402**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» reason|string|false|none|none|
|» detail|string|false|none|none|

Status Code **403**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» reason|string|false|none|none|
|» detail|string|false|none|none|

Status Code **404**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» reason|string|false|none|none|
|» detail|string|false|none|none|

Status Code **409**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» reason|string|false|none|none|
|» detail|string|false|none|none|

Status Code **413**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» reason|string|false|none|none|
|» detail|string|false|none|none|

Status Code **429**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» reason|string|false|none|none|
|» detail|string|false|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
apiKeyAuth
</aside>

## Cancel the in-flight turn

> Code samples

```shell
# You can also use wget
curl -X POST https://app.remo-code.com/api/chat/sessions/{id}/cancel \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript

const headers = {
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/chat/sessions/{id}/cancel',
{
  method: 'POST',

  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`POST /api/chat/sessions/{id}/cancel`

<h3 id="cancel-the-in-flight-turn-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|id|path|string|true|none|

> Example responses

> 202 Response

```json
{
  "ok": true
}
```

<h3 id="cancel-the-in-flight-turn-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|202|[Accepted](https://tools.ietf.org/html/rfc7231#section-6.3.3)|Forwarded|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing/invalid api key|Inline|
|403|[Forbidden](https://tools.ietf.org/html/rfc7231#section-6.5.3)|Key lacks the explicit chat:session scope|Inline|
|404|[Not Found](https://tools.ietf.org/html/rfc7231#section-6.5.4)|No such session for this user|Inline|
|409|[Conflict](https://tools.ietf.org/html/rfc7231#section-6.5.8)|session_offline|Inline|

<h3 id="cancel-the-in-flight-turn-responseschema">Response Schema</h3>

Status Code **202**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» ok|boolean|true|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» reason|string|false|none|none|
|» detail|string|false|none|none|

Status Code **403**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» reason|string|false|none|none|
|» detail|string|false|none|none|

Status Code **404**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» reason|string|false|none|none|
|» detail|string|false|none|none|

Status Code **409**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» reason|string|false|none|none|
|» detail|string|false|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
apiKeyAuth
</aside>

## Answer a permission_request

> Code samples

```shell
# You can also use wget
curl -X POST https://app.remo-code.com/api/chat/sessions/{id}/permission \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript
const inputBody = '{
  "request_id": "string",
  "approved": true
}';
const headers = {
  'Content-Type':'application/json',
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/chat/sessions/{id}/permission',
{
  method: 'POST',
  body: inputBody,
  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`POST /api/chat/sessions/{id}/permission`

> Body parameter

```json
{
  "request_id": "string",
  "approved": true
}
```

<h3 id="answer-a-permission_request-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|id|path|string|true|none|
|body|body|object|false|none|
|» request_id|body|string|true|none|
|» approved|body|boolean|true|none|

> Example responses

> 202 Response

```json
{
  "ok": true
}
```

<h3 id="answer-a-permission_request-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|202|[Accepted](https://tools.ietf.org/html/rfc7231#section-6.3.3)|Forwarded|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing/invalid api key|Inline|
|403|[Forbidden](https://tools.ietf.org/html/rfc7231#section-6.5.3)|Key lacks the explicit chat:session scope|Inline|
|404|[Not Found](https://tools.ietf.org/html/rfc7231#section-6.5.4)|No such session for this user|Inline|
|409|[Conflict](https://tools.ietf.org/html/rfc7231#section-6.5.8)|session_offline|Inline|

<h3 id="answer-a-permission_request-responseschema">Response Schema</h3>

Status Code **202**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» ok|boolean|true|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» reason|string|false|none|none|
|» detail|string|false|none|none|

Status Code **403**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» reason|string|false|none|none|
|» detail|string|false|none|none|

Status Code **404**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» reason|string|false|none|none|
|» detail|string|false|none|none|

Status Code **409**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» reason|string|false|none|none|
|» detail|string|false|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
apiKeyAuth
</aside>

## Answer a user_question

> Code samples

```shell
# You can also use wget
curl -X POST https://app.remo-code.com/api/chat/sessions/{id}/question \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript
const inputBody = '{
  "request_id": "string",
  "answer": "string"
}';
const headers = {
  'Content-Type':'application/json',
  'Accept':'application/json',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/chat/sessions/{id}/question',
{
  method: 'POST',
  body: inputBody,
  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`POST /api/chat/sessions/{id}/question`

> Body parameter

```json
{
  "request_id": "string",
  "answer": "string"
}
```

<h3 id="answer-a-user_question-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|id|path|string|true|none|
|body|body|object|false|none|
|» request_id|body|string|true|none|
|» answer|body|string|true|none|

> Example responses

> 202 Response

```json
{
  "ok": true
}
```

<h3 id="answer-a-user_question-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|202|[Accepted](https://tools.ietf.org/html/rfc7231#section-6.3.3)|Forwarded|Inline|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing/invalid api key|Inline|
|403|[Forbidden](https://tools.ietf.org/html/rfc7231#section-6.5.3)|Key lacks the explicit chat:session scope|Inline|
|404|[Not Found](https://tools.ietf.org/html/rfc7231#section-6.5.4)|No such session for this user|Inline|
|409|[Conflict](https://tools.ietf.org/html/rfc7231#section-6.5.8)|session_offline|Inline|

<h3 id="answer-a-user_question-responseschema">Response Schema</h3>

Status Code **202**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» ok|boolean|true|none|none|

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» reason|string|false|none|none|
|» detail|string|false|none|none|

Status Code **403**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» reason|string|false|none|none|
|» detail|string|false|none|none|

Status Code **404**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» reason|string|false|none|none|
|» detail|string|false|none|none|

Status Code **409**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» reason|string|false|none|none|
|» detail|string|false|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
apiKeyAuth
</aside>

## SSE stream of the session's ChatEvents (each data: line = the /ws/client JSON; 15s heartbeat comment; refetch /messages on reconnect)

> Code samples

```shell
# You can also use wget
curl -X GET https://app.remo-code.com/api/chat/sessions/{id}/events \
  -H 'Accept: text/event-stream' \
  -H 'Authorization: Bearer {access-token}'

```

```javascript

const headers = {
  'Accept':'text/event-stream',
  'Authorization':'Bearer {access-token}'
};

fetch('https://app.remo-code.com/api/chat/sessions/{id}/events',
{
  method: 'GET',

  headers: headers
})
.then(function(res) {
    return res.json();
}).then(function(body) {
    console.log(body);
});

```

`GET /api/chat/sessions/{id}/events`

<h3 id="sse-stream-of-the-session's-chatevents-(each-data:-line-=-the-/ws/client-json;-15s-heartbeat-comment;-refetch-/messages-on-reconnect)-parameters">Parameters</h3>

|Name|In|Type|Required|Description|
|---|---|---|---|---|
|id|path|string|true|none|

> Example responses

> 200 Response

> 401 Response

```json
{
  "error": "string",
  "reason": "string",
  "detail": "string"
}
```

<h3 id="sse-stream-of-the-session's-chatevents-(each-data:-line-=-the-/ws/client-json;-15s-heartbeat-comment;-refetch-/messages-on-reconnect)-responses">Responses</h3>

|Status|Meaning|Description|Schema|
|---|---|---|---|
|200|[OK](https://tools.ietf.org/html/rfc7231#section-6.3.1)|text/event-stream|string|
|401|[Unauthorized](https://tools.ietf.org/html/rfc7235#section-3.1)|Missing/invalid api key|Inline|
|403|[Forbidden](https://tools.ietf.org/html/rfc7231#section-6.5.3)|Key lacks the explicit chat:session scope|Inline|
|404|[Not Found](https://tools.ietf.org/html/rfc7231#section-6.5.4)|No such session for this user|Inline|
|429|[Too Many Requests](https://tools.ietf.org/html/rfc6585#section-4)|Too many concurrent streams for this key|Inline|

<h3 id="sse-stream-of-the-session's-chatevents-(each-data:-line-=-the-/ws/client-json;-15s-heartbeat-comment;-refetch-/messages-on-reconnect)-responseschema">Response Schema</h3>

Status Code **401**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» reason|string|false|none|none|
|» detail|string|false|none|none|

Status Code **403**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» reason|string|false|none|none|
|» detail|string|false|none|none|

Status Code **404**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» reason|string|false|none|none|
|» detail|string|false|none|none|

Status Code **429**

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» error|string|true|none|none|
|» reason|string|false|none|none|
|» detail|string|false|none|none|

<aside class="warning">
To perform this operation, you must be authenticated by means of one of the following methods:
apiKeyAuth
</aside>

# Schemas

<h2 id="tocS_ExtWork">ExtWork</h2>
<!-- backwards compatibility -->
<a id="schemaextwork"></a>
<a id="schema_ExtWork"></a>
<a id="tocSextwork"></a>
<a id="tocsextwork"></a>

```json
{
  "work_id": "string",
  "session_id": "string",
  "status": "queued",
  "summary": "string",
  "branch": "string",
  "files_changed": [
    "string"
  ],
  "commit_shas": [
    "string"
  ],
  "hub_qc": null,
  "agent_self_check": null,
  "deploy_status": "string",
  "diff_url": "string",
  "pr_url": "string",
  "preview_url": "string",
  "published": true,
  "live_url": "string",
  "blocker": "string",
  "reason": "string",
  "auto_publish": true,
  "repo_ident": "string",
  "site_key": "string"
}

```

### Properties

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|work_id|string|true|none|none|
|session_id|string|false|none|none|
|status|string|true|none|none|
|summary|string¦null|true|none|none|
|branch|string¦null|true|none|The branch the agent pushed. Its authority ends here — it does not deploy, publish or merge.|
|files_changed|[string]|true|none|HUB-OBSERVED — derived from the branch diff, not from the agent's claimed file list.|
|commit_shas|[string]|true|none|none|
|hub_qc|any|false|none|HUB-OBSERVED evidence: the diff-scope check (every file under work_sites.site_dir), the real build exit code, and the hub's own HTTPS probe. This — not the agent — gates the publish.|
|agent_self_check|any|false|none|The agent's self-report. ADVISORY metadata only; never the basis of a publish decision.|
|deploy_status|string¦null|true|none|not_permitted | qc_failed | branch_moved_after_qc | merge_failed | deploy_failed | live_probe_failed | published|
|diff_url|string¦null|true|none|none|
|pr_url|string¦null|true|none|none|
|preview_url|string¦null|true|none|none|
|published|boolean|true|none|TRUE only when the HUB ITSELF performed the deploy (site.auto_publish AND hub-verified diff-scope AND hub-verified build AND hub-verified 2xx probe). The agent cannot set it; finalizeWork also ANDs it with the site flag in SQL as a backstop.|
|live_url|string¦null|true|none|none|
|blocker|string¦null|true|none|e.g. suspected_injection, unparseable_reply, or why a human is needed.|
|reason|string¦null|true|none|Why a non-terminal-success work item ended that way — over_daily_cost_cap, over_daily_token_cap, over_work_rate, repo_not_allowlisted, automation_blocked_on_pty:external-work (governedAutomationPtyGate -- an external actor is never eligible to drive a pty-interactive session), session_offline, work_timeout.|
|auto_publish|boolean|true|none|none|
|repo_ident|string|true|none|none|
|site_key|string|true|none|none|

#### Enumerated Values

|Property|Value|
|---|---|
|status|queued|
|status|dispatched|
|status|verifying|
|status|completed|
|status|qc_failed|
|status|needs_human|
|status|timeout|
|status|skipped|
|status|failed|

<h2 id="tocS_CorchProject">CorchProject</h2>
<!-- backwards compatibility -->
<a id="schemacorchproject"></a>
<a id="schema_CorchProject"></a>
<a id="tocScorchproject"></a>
<a id="tocscorchproject"></a>

```json
{
  "id": "string",
  "repo_ident": "string",
  "priority": 0,
  "daily_token_budget": 0,
  "enabled": true,
  "accept_external": true
}

```

### Properties

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|id|string|true|none|none|
|repo_ident|string|true|none|none|
|priority|integer|true|none|none|
|daily_token_budget|any|true|none|none|

anyOf

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» *anonymous*|number|false|none|none|

or

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» *anonymous*|string|false|none|none|

continued

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|enabled|boolean|true|none|none|
|accept_external|boolean|true|none|none|

<h2 id="tocS_CorchWorkItem">CorchWorkItem</h2>
<!-- backwards compatibility -->
<a id="schemacorchworkitem"></a>
<a id="schema_CorchWorkItem"></a>
<a id="tocScorchworkitem"></a>
<a id="tocscorchworkitem"></a>

```json
{
  "id": "string",
  "project_id": "string",
  "source": "manual",
  "source_ref": "string",
  "title": "string",
  "status": "queued",
  "wait_reason": "string",
  "attempts": 0,
  "branch": "string"
}

```

### Properties

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|id|string|true|none|none|
|project_id|string|true|none|none|
|source|string|true|none|none|
|source_ref|string|true|none|none|
|title|string|true|none|none|
|status|string|true|none|none|
|wait_reason|string¦null|true|none|none|
|attempts|integer|true|none|none|
|branch|string|true|none|none|

#### Enumerated Values

|Property|Value|
|---|---|
|source|manual|
|source|gsd_console|
|source|aaf|
|source|memlog|
|status|queued|
|status|running|
|status|pr_open|
|status|done|
|status|blocked|
|status|cancelled|

<h2 id="tocS_QuotaSnapshotAccount">QuotaSnapshotAccount</h2>
<!-- backwards compatibility -->
<a id="schemaquotasnapshotaccount"></a>
<a id="schema_QuotaSnapshotAccount"></a>
<a id="tocSquotasnapshotaccount"></a>
<a id="tocsquotasnapshotaccount"></a>

```json
{
  "account_id": "string",
  "slot": "string",
  "five_h_pct": 0,
  "seven_d_pct": 0,
  "resets_5h": "2019-08-24T14:15:22Z",
  "resets_7d": "2019-08-24T14:15:22Z",
  "fetched_at": "2019-08-24T14:15:22Z",
  "source": "string",
  "enabled": true,
  "blocked": true,
  "current": true
}

```

### Properties

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|account_id|string|true|none|none|
|slot|any|true|none|none|

anyOf

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» *anonymous*|string|false|none|none|

or

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» *anonymous*|integer|false|none|none|

or

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|» *anonymous*|any|false|none|none|

continued

|Name|Type|Required|Restrictions|Description|
|---|---|---|---|---|
|five_h_pct|number¦null|true|none|none|
|seven_d_pct|number¦null|true|none|none|
|resets_5h|string(date-time)¦null|true|none|none|
|resets_7d|string(date-time)¦null|true|none|none|
|fetched_at|string(date-time)¦null|true|none|none|
|source|string|true|none|none|
|enabled|boolean|true|none|none|
|blocked|boolean|true|none|none|
|current|boolean|true|none|none|

