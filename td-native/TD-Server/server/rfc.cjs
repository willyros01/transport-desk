'use strict';
// The worker has exactly one transport implementation per landscape type (connectors/index.cjs). No mode switch or
// fallback. Operation-style calls go to the landscape that owns the target system or transport.
async function connect(){return {mode:'sap',call:(request,options)=>require('./connectors/index.cjs').call(request,options)};}
module.exports={connect};
