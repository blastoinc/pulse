// Part of the self-contained script served by html().
export const trustUI = String.raw`
      let trustFlags, monitoredBot, health, discovery = 0;
      async function discoverTrust() {
        trustFlags = null;
        monitoredBot = "";
      }
      function leaveHealth() {
        health = null;
      }
      async function healthView() {}
      async function trustClick() {}
      async function trustSubmit() {}
`;
