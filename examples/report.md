# Rift · OpenAPI compatibility

` Orbit Payments 1.4.0 ` → ` Orbit Payments 2.0.0 `

**6 breaking  ·  2 review  ·  2 info**

## Breaking changes

- ` GET /payments `  ·  ` maximum.changed `  
  ` query parameter "limit" — The upper bound is now 100 (inclusive). Previously valid requests may be rejected. `  
  ` /paths/~1payments/get/parameters/0/schema/maximum `  
  Example request value accepted only by baseline: ` 101 `

- ` GET /payments `  ·  ` enum.widened `  
  ` Added allowed values "refunded". Clients may receive values outside the old contract. `  
  ` /paths/~1payments/get/responses/200/content/application~1json/schema/items/properties/status/enum `  
  Example response value allowed only by candidate: ` [{"id":"x","status":"refunded","receipt":"x"}] `

- ` GET /payments `  ·  ` required.removed `  
  ` Property "receipt" is no longer guaranteed. Clients may receive values outside the old contract. `  
  ` /paths/~1payments/get/responses/200/content/application~1json/schema/items/properties/receipt `  
  Example response value allowed only by candidate: ` [{"id":"x","status":"pending"}] `

- ` POST /payments `  ·  ` required.added `  
  ` Property "currency" is now required. Previously valid requests may be rejected. `  
  ` /paths/~1payments/post/requestBody/content/application~1json/schema/properties/currency `  
  Example request value accepted only by baseline: ` {"amount":1} `

- ` POST /payments `  ·  ` enum.narrowed `  
  ` Removed allowed values "GBP". Previously valid requests may be rejected. `  
  ` /paths/~1payments/post/requestBody/content/application~1json/schema/properties/currency/enum `  
  Example request value accepted only by baseline: ` {"amount":1,"currency":"GBP"} `

- ` POST /refunds `  ·  ` operation.removed `  
  ` Removed operation POST /refunds. `  
  ` /paths/~1refunds/post `

## Needs review

- ` GET /payments `  ·  ` response.added `  
  ` Added response 429. Verify client handling. `  
  ` /paths/~1payments/get/responses/429 `

- ` POST /payments `  ·  ` operation.id `  
  ` Operation ID changed from createPayment to submitPayment. Check generated clients. `  
  ` /paths/~1payments/post/operationId `

## Information

- ` GET /balances `  ·  ` operation.added `  
  ` Added operation GET /balances. `  
  ` /paths/~1balances/get `

- ` GET /payments `  ·  ` parameter.added `  
  ` Added optional query parameter "cursor". `  
  ` /paths/~1payments/get/parameters/1 `
