'use strict';
// Explicit customer classification takes precedence; the ID fallback preserves earlier TD configurations.
function isProductionRoute(route){return typeof route?.isProduction==='boolean'?route.isProduction:route?.id==='qa-prd';}
module.exports={isProductionRoute};
