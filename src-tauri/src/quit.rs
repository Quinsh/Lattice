//! Normal macOS Quit (menu, keyboard or Dock) calls NSApplication.terminate:.
//! Tao's applicationWillTerminate notification is already too late to cancel.
//! Add only the missing optional delegate method and leave the delegate intact.
use objc2::{
    ffi,
    runtime::{AnyObject, AnyProtocol, Bool, Imp, Sel},
    sel, MainThreadMarker,
};
use objc2_app_kit::{NSApplication, NSApplicationTerminateReply as Reply};
use std::sync::OnceLock;
use tauri::{AppHandle, Manager};

static APP: OnceLock<AppHandle> = OnceLock::new();

extern "C-unwind" fn should_terminate(_: &AnyObject, _: Sel, _: &NSApplication) -> Reply {
    if let Some(window) = APP.get().and_then(|app| app.get_webview_window("main")) {
        // Ask the webview to flush its writes or keep editing. A successful
        // close destroys the last window, ending the normal Tauri event loop.
        let _ = window.close();
        Reply::TerminateCancel
    } else {
        Reply::TerminateNow
    }
}

pub fn install(app: &AppHandle) -> Result<(), &'static str> {
    let mtm = MainThreadMarker::new().ok_or("Expected the main thread")?;
    let ns_app = NSApplication::sharedApplication(mtm);
    let delegate = ns_app.delegate().ok_or("Missing application delegate")?;
    let object: &AnyObject = (*delegate).as_ref();
    let class = object.class();
    let selector = sel!(applicationShouldTerminate:);
    if class.responds_to(selector) {
        // A future runtime may provide this hook itself. Do not override it.
        return Ok(());
    }
    let protocol = AnyProtocol::get(c"NSApplicationDelegate").ok_or("Missing delegate protocol")?;
    APP.set(app.clone())
        .map_err(|_| "Guard already installed")?;
    // SAFETY: The callback has the exact AppKit instance-method signature.
    // Use the protocol's own encoding, adding the optional method only to the
    // application's concrete delegate on the main thread. Never replace an IMP.
    unsafe {
        let description =
            ffi::protocol_getMethodDescription(protocol, selector, Bool::NO, Bool::YES);
        type Callback = extern "C-unwind" fn(&AnyObject, Sel, &NSApplication) -> Reply;
        let implementation = std::mem::transmute::<Callback, Imp>(should_terminate);
        if description.types.is_null()
            || !ffi::class_addMethod(
                std::ptr::from_ref(class).cast_mut(),
                selector,
                implementation,
                description.types,
            )
            .as_bool()
        {
            return Err("Could not install the application quit guard");
        }
    }
    Ok(())
}
