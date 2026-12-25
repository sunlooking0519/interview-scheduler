type PickerWindow = Window & {
  gapi?: { load:(name:string,options:{callback:()=>void;onerror:()=>void})=>void };
  google?: { picker?:typeof google.picker };
};
type Setup = { token:string; appId:string; developerKey?:string };
let loading:Promise<typeof google.picker> | undefined;

function loadPicker() {
  const host=window as PickerWindow;
  if(host.google?.picker) return Promise.resolve(host.google.picker);
  if(!loading) loading=new Promise<typeof google.picker>((resolve,reject)=>{
    const failed=()=>reject(new Error("Google Picker를 열지 못했습니다. 네트워크 및 브라우저 차단 설정을 확인하세요."));
    const timeout=setTimeout(failed,20000);
    function loaded() {
      clearTimeout(timeout);
      if(host.google?.picker) resolve(host.google.picker);
      else failed();
    }
    function init() {
      if(!host.gapi) return failed();
      host.gapi.load("picker",{callback:loaded,onerror:failed});
    }
    if(host.gapi) return init();
    const script=document.createElement("script");
    script.src="https://apis.google.com/js/api.js";
    script.async=true;
    script.onload=init;
    script.onerror=failed;
    document.head.appendChild(script);
  }).catch(e=>{loading=undefined;throw e;});
  return loading;
}

export async function pickFolder(setup:Setup,signal:AbortSignal):Promise<string> {
  const api=await loadPicker();
  return new Promise((resolve,reject)=>{
    if(signal.aborted) return reject(new Error("폴더 선택을 취소했습니다."));
    const view=new api.DocsView(api.ViewId.FOLDERS)
      .setIncludeFolders(true).setSelectFolderEnabled(true)
      .setMimeTypes("application/vnd.google-apps.folder").setMode(api.DocsViewMode.LIST);
    const builder=new api.PickerBuilder().setAppId(setup.appId).setOAuthToken(setup.token)
      .setOrigin(window.location.origin).setLocale("ko").setTitle("팩스 PDF 저장 폴더 선택").addView(view);
    if(setup.developerKey) builder.setDeveloperKey(setup.developerKey);
    function close() {
      signal.removeEventListener("abort",cancel);
      picker.dispose();
    }
    function cancel() {
      close();
      reject(new Error("폴더 선택을 취소했습니다."));
    }
    const picker=builder.setCallback(result=>{
      if(result.action===api.Action.CANCEL) return cancel();
      if(result.action===api.Action.ERROR) {
        close();
        reject(new Error("Google Picker API 사용 설정과 브라우저용 API 키를 확인하세요."));
      }
      if(result.action!==api.Action.PICKED) return;
      const id=result.docs?.[0]?.id;
      close();
      if(id && /^[\w-]+$/.test(id)) resolve(id);
      else reject(new Error("선택한 폴더를 확인하지 못했습니다."));
    }).build();
    signal.addEventListener("abort",cancel,{once:true});
    picker.setVisible(true);
  });
}
