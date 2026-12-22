---
"@nifrajs/schema": patch
---

A schema that nests a schema-valued `additionalProperties` inside another no longer throws on valid
input. TypeBox's generated code reads `value[key][key]` there, so such a schema is checked without
code generation.
