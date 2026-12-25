---
"@nifrajs/core": minor
"@nifrajs/middleware": minor
---

Method-override headers (`x-http-method-override`, `x-method-override`, `x-http-method`) on any
method but `GET` and `HEAD`, when they carry a value, are now refused with `400 method_override_not_allowed`. Installing
`methodOverride()` on the serving app, or on a route-less server it `merge()`s, turns the check off,
as does `rejectMethodOverride: false`.
A `staticResponse()` route that no hook or mount can touch is not checked, and stays native.
