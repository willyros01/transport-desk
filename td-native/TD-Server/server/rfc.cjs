'use strict';
// The worker has exactly one transport implementation. No mode switch or fallback.
async function connect(){return {mode:'sap',call:request=>require('./sap-connection.cjs').call(request)};}
module.exports={connect};
