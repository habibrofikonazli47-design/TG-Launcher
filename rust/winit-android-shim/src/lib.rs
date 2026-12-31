//! Compatibility shim for Horizon's current Android event-loop creation pattern.
//!
//! Upstream Winit 0.30.13 correctly requires AndroidApp to be passed to every event-loop builder.
//! Horizon's game code creates those builders internally with EventLoop::new()/builder(). The
//! TG Android entry point stores the AndroidApp for this Activity invocation; this wrapper injects
//! its clone immediately before the upstream builder is built. All other public Winit APIs are
//! re-exported from the unchanged upstream Winit crate.

pub use winit_upstream::{
    application,
    changelog,
    dpi,
    error,
    event,
    keyboard,
    monitor,
    platform,
    raw_window_handle,
    window,
};

#[cfg(feature = "rwh_04")]
pub use winit_upstream::raw_window_handle_04;
#[cfg(feature = "rwh_05")]
pub use winit_upstream::raw_window_handle_05;

#[cfg(target_os = "android")]
use std::cell::RefCell;

#[cfg(target_os = "android")]
thread_local! {
    static TG_ANDROID_APP: RefCell<Option<winit_upstream::platform::android::activity::AndroidApp>> =
        const { RefCell::new(None) };
}

/// Supplies the Activity instance passed to this invocation of android_main().
/// A thread-local is used because Winit requires event-loop creation on the Android main thread,
/// and Android may recreate the Activity with a new AndroidApp instance.
#[cfg(target_os = "android")]
pub fn set_android_app(app: winit_upstream::platform::android::activity::AndroidApp) {
    TG_ANDROID_APP.with(|stored| *stored.borrow_mut() = Some(app));
}

#[cfg(not(target_os = "android"))]
pub fn set_android_app(_: ()) {}

#[cfg(target_os = "android")]
fn current_android_app() -> winit_upstream::platform::android::activity::AndroidApp {
    TG_ANDROID_APP.with(|stored| {
        stored
            .borrow()
            .clone()
            .expect("TG Horizon: android_main must supply AndroidApp before Winit creates an event loop")
    })
}

pub mod event_loop {
    use std::ops::{Deref, DerefMut};

    use winit_upstream::error::EventLoopError;
    use winit_upstream::event_loop as upstream;

    pub use upstream::{
        ActiveEventLoop,
        ControlFlow,
        DeviceEvents,
        EventLoopClosed,
        EventLoopProxy,
    };

    pub struct EventLoop<T: 'static> {
        inner: upstream::EventLoop<T>,
    }

    impl<T: 'static> Deref for EventLoop<T> {
        type Target = upstream::EventLoop<T>;

        fn deref(&self) -> &Self::Target {
            &self.inner
        }
    }

    impl<T: 'static> DerefMut for EventLoop<T> {
        fn deref_mut(&mut self) -> &mut Self::Target {
            &mut self.inner
        }
    }

    impl EventLoop<()> {
        pub fn new() -> Result<Self, EventLoopError> {
            Self::builder().build()
        }

        pub fn builder() -> EventLoopBuilder<()> {
            EventLoopBuilder {
                inner: upstream::EventLoop::builder(),
            }
        }
    }

    impl<T: 'static> EventLoop<T> {
        pub fn with_user_event() -> EventLoopBuilder<T> {
            EventLoopBuilder {
                inner: upstream::EventLoop::with_user_event(),
            }
        }

        pub fn run_app<A: winit_upstream::application::ApplicationHandler<T>>(
            self,
            app: &mut A,
        ) -> Result<(), EventLoopError> {
            self.inner.run_app(app)
        }

        pub fn create_proxy(&self) -> EventLoopProxy<T> {
            self.inner.create_proxy()
        }
    }

    pub struct EventLoopBuilder<T: 'static> {
        inner: upstream::EventLoopBuilder<T>,
    }

    impl<T: 'static> Deref for EventLoopBuilder<T> {
        type Target = upstream::EventLoopBuilder<T>;

        fn deref(&self) -> &Self::Target {
            &self.inner
        }
    }

    impl<T: 'static> DerefMut for EventLoopBuilder<T> {
        fn deref_mut(&mut self) -> &mut Self::Target {
            &mut self.inner
        }
    }

    impl EventLoopBuilder<()> {
        #[deprecated = "use EventLoop::builder instead"]
        pub fn new() -> Self {
            EventLoop::builder()
        }
    }

    impl<T: 'static> EventLoopBuilder<T> {
        pub fn build(&mut self) -> Result<EventLoop<T>, EventLoopError> {
            #[cfg(target_os = "android")]
            {
                use winit_upstream::platform::android::EventLoopBuilderExtAndroid;
                self.inner.with_android_app(crate::current_android_app());
            }

            self.inner.build().map(|inner| EventLoop { inner })
        }
    }
}
