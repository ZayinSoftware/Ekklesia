// Every line below is a browser-native dialog. The repository's lint must refuse each one.
alert("a");
window.alert("b");
confirm("c");
window.confirm("d");
prompt("e");
window.prompt("f");
globalThis.confirm("g");
window["alert"]("h");
