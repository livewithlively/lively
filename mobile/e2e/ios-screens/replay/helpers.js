exports.act=(page,action)=>page.evaluate((action)=>window.dispatchEvent(new CustomEvent('lively:native-phone-action',{detail:{version:1,documentId:window.__livelyPhoneDocumentId,action}})),action);
exports.dock=(page,p)=>page.evaluate((p)=>window.dispatchEvent(new CustomEvent('lively:native-dock-select',{detail:{version:1,documentId:window.__livelyPhoneDocumentId,page:p}})),p);
