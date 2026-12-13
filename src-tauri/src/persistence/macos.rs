//! Darwin's safe-save policy for an existing document. Work on open descriptors
//! so a changed pathname cannot redirect the metadata copy.
use std::{
    ffi::{c_char, c_int, c_void, CStr, CString},
    fs::File,
    io::{self, Error, ErrorKind},
    os::{
        fd::AsRawFd,
        macos::fs::{FileTimesExt, MetadataExt},
        unix::fs::OpenOptionsExt,
    },
    path::Path,
    ptr,
};

// From the macOS SDK's unistd.h, sys/acl.h, sys/xattr.h and xattr_flags.h.
unsafe extern "C" {
    fn fchflags(fd: c_int, flags: u32) -> c_int;
    fn faccessat(fd: c_int, path: *const c_char, mode: c_int, flags: c_int) -> c_int;
    fn acl_get_fd(fd: c_int) -> *mut c_void;
    fn acl_init(count: c_int) -> *mut c_void;
    fn acl_set_fd(fd: c_int, acl: *mut c_void) -> c_int;
    fn acl_free(acl: *mut c_void) -> c_int;
    fn flistxattr(fd: c_int, names: *mut c_char, len: usize, options: c_int) -> isize;
    fn fgetxattr(
        fd: c_int,
        name: *const c_char,
        data: *mut c_void,
        len: usize,
        position: u32,
        options: c_int,
    ) -> isize;
    fn fsetxattr(
        fd: c_int,
        name: *const c_char,
        data: *const c_void,
        len: usize,
        position: u32,
        options: c_int,
    ) -> c_int;
    fn xattr_preserve_for_intent(name: *const c_char, intent: u32) -> c_int;
}

pub(super) fn open_for_replacement(folder: &File, name: &str, target: &Path) -> io::Result<File> {
    // sys/unistd.h and sys/fcntl.h. An ACL may permit writing but forbid
    // replacement. Don't install a deny-delete ACL on an unremovable temp file.
    const DELETE_OK: c_int = 1 << 12;
    const AT_EACCESS: c_int = 0x10;
    const AT_SYMLINK_NOFOLLOW: c_int = 0x20;
    let name = CString::new(name)?;
    // SAFETY: the folder and the NUL-terminated filename outlive the call.
    if unsafe {
        faccessat(
            folder.as_raw_fd(),
            name.as_ptr(),
            DELETE_OK,
            AT_EACCESS | AT_SYMLINK_NOFOLLOW,
        )
    } != 0
    {
        return Err(Error::last_os_error());
    }
    // sys/fcntl.h. A link or FIFO swapped in since lstat must not redirect or hang a save.
    const O_NOFOLLOW: c_int = 0x100;
    const O_NONBLOCK: c_int = 0x4;
    File::options()
        .read(true)
        .write(true)
        .custom_flags(O_NOFOLLOW | O_NONBLOCK)
        .open(target)
}

struct Acl(*mut c_void);

impl Drop for Acl {
    fn drop(&mut self) {
        // SAFETY: Acl owns a non-null object returned by acl_get_fd or acl_init.
        unsafe { acl_free(self.0) };
    }
}

impl Acl {
    fn read(file: &File) -> io::Result<Option<Self>> {
        // SAFETY: the descriptor remains open for the call.
        let acl = unsafe { acl_get_fd(file.as_raw_fd()) };
        if !acl.is_null() {
            return Ok(Some(Self(acl)));
        }
        let error = Error::last_os_error();
        match error.kind() {
            // Darwin reports ENOENT for a regular file with no extended ACL.
            ErrorKind::NotFound | ErrorKind::Unsupported => Ok(None),
            _ => Err(error),
        }
    }

    fn apply(&self, file: &File) -> io::Result<()> {
        // SAFETY: both the descriptor and ACL remain valid for the call.
        if unsafe { acl_set_fd(file.as_raw_fd(), self.0) } != 0 {
            return Err(Error::last_os_error());
        }
        Ok(())
    }
}

pub(super) fn prepare_private_temp(tmp: &File) -> io::Result<()> {
    if Acl::read(tmp)?.is_some() {
        // SAFETY: zero requests an empty ACL. Check allocation before use.
        let empty = unsafe { acl_init(0) };
        if empty.is_null() {
            return Err(Error::last_os_error());
        }
        Acl(empty).apply(tmp)?;
    }
    Ok(())
}

// Both list and get accept NULL to query the required buffer length.
fn read_bytes(read: impl Fn(*mut u8, usize) -> isize) -> io::Result<Vec<u8>> {
    let length = usize::try_from(read(ptr::null_mut(), 0)).map_err(|_| Error::last_os_error())?;
    let mut data = Vec::new();
    data.try_reserve_exact(length).map_err(Error::other)?;
    data.resize(length, 0);
    if length > 0 {
        let received = read(data.as_mut_ptr(), length);
        if received < 0 {
            return Err(Error::last_os_error());
        }
        if received as usize != length {
            return Err(Error::other("File metadata changed during save."));
        }
    }
    Ok(data)
}

fn should_preserve(name: &CStr) -> bool {
    // Keep Finder labels, the creator code and quarantine on a download.
    // Leave system provenance, access tokens and file-provider state to macOS.
    if name == c"com.apple.quarantine" || name == c"com.apple.FinderInfo" {
        return true;
    }
    let bytes = name.to_bytes();
    if bytes.starts_with(b"com.apple.") && !bytes.starts_with(b"com.apple.metadata:") {
        return false;
    }
    // Finder tags and ordinary attributes survive. Checksums and attributes
    // marked content-dependent or never-preserve do not.
    const XATTR_OPERATION_INTENT_SAVE: u32 = 2;
    // SAFETY: name is a live, NUL-terminated string.
    unsafe { xattr_preserve_for_intent(name.as_ptr(), XATTR_OPERATION_INTENT_SAVE) != 0 }
}

pub(super) fn preserve(source: &File, tmp: &File) -> io::Result<()> {
    let fd = source.as_raw_fd();
    // SAFETY: read_bytes supplies either NULL/0 or a buffer valid for len bytes.
    let names = match read_bytes(|data, len| unsafe { flistxattr(fd, data.cast(), len, 0) }) {
        Ok(names) => names,
        Err(error) if error.kind() == ErrorKind::Unsupported => Vec::new(),
        Err(error) => return Err(error),
    };
    for bytes in names.split_inclusive(|&c| c == 0) {
        let name = CStr::from_bytes_with_nul(bytes).map_err(Error::other)?;
        // A resource fork can contain a second, independently authored
        // stream. A Markdown replacement can neither interpret nor drop it.
        if name == c"com.apple.ResourceFork" {
            return Err(Error::other("This file has a separate resource fork."));
        }
        if !should_preserve(name) {
            continue;
        }
        // SAFETY: the name is NUL-terminated and both descriptors and buffers
        // remain live through these synchronous calls. No authorization overrides.
        let value = read_bytes(|data, len| unsafe {
            fgetxattr(fd, name.as_ptr(), data.cast(), len, 0, 0)
        })?;
        if unsafe {
            fsetxattr(
                tmp.as_raw_fd(),
                name.as_ptr(),
                value.as_ptr().cast(),
                value.len(),
                0,
                0,
            )
        } != 0
        {
            return Err(Error::last_os_error());
        }
    }
    // Keep Finder's creation date and the user-visible flags that remain
    // meaningful for new content. Never transfer immutability or system bits.
    let metadata = source.metadata()?;
    if let Ok(created) = metadata.created() {
        if let Err(err) = tmp.set_times(std::fs::FileTimes::new().set_created(created)) {
            if err.kind() != ErrorKind::Unsupported {
                return Err(err);
            }
        }
    }
    const UF_NODUMP: u32 = 0x0001;
    const UF_HIDDEN: u32 = 0x8000;
    let flags = metadata.st_flags() & (UF_HIDDEN | UF_NODUMP);
    if flags != 0 {
        let current = tmp.metadata()?.st_flags();
        // SAFETY: tmp owns the open descriptor and flags is a Darwin mask.
        if unsafe { fchflags(tmp.as_raw_fd(), current | flags) } != 0 {
            return Err(Error::last_os_error());
        }
    }
    // Install the exact ACL last. In particular, don't merge new inherited
    // access rules with the original, as COPYFILE_ACL would.
    if let Some(acl) = Acl::read(source)? {
        acl.apply(tmp)?;
    }
    Ok(())
}
