// LocationProbe: test-only instrumentation for reproducing
// https://github.com/douglasjunior/react-native-get-location/issues/80
//
// It swizzles a few CLLocationManager methods, so it can see (and optionally fake) what
// react-native-get-location does. It works whichever version of the library is installed.
//
// Two modes:
//  - Real mode (default): everything passes through to Core Location. The probe only records
//    who calls -requestWhenInUseAuthorization / -startUpdatingLocation and tracks the real
//    authorization status. Use it with a real "Allow Once" grant.
//  - Simulation mode: -authorizationStatus returns a status chosen by JS, the library's
//    -requestWhenInUseAuthorization is recorded but not forwarded (no real prompt), and JS can
//    fire -locationManagerDidChangeAuthorization: on the library's managers. This replays the
//    "Allow Once grant expired mid-request" sequence deterministically on a simulator.
//
// The key signal is an "unexpected prompt": the library calling -requestWhenInUseAuthorization
// on a manager that already started updating location. That is exactly the bug in issue #80.

#import <CoreLocation/CoreLocation.h>
#import <React/RCTBridgeModule.h>
#import <objc/runtime.h>

static NSString *const kLibraryDelegateClass = @"RNGLLocationRequest";

static BOOL gSimEnabled = NO;
static CLAuthorizationStatus gSimStatus = kCLAuthorizationStatusNotDetermined;
static BOOL gBlockFixes = YES;
static BOOL gForwardPrompts = NO; // simulation: still show the real system prompt (for the demo video)

static NSHashTable<CLLocationManager *> *gManagers;        // every manager with a delegate (weak)
static NSHashTable<CLLocationManager *> *gStartedManagers; // library managers that started updates (weak)
static NSMutableArray<NSDictionary *> *gEvents;
static NSInteger gLibPromptCount = 0;
static NSInteger gLibUnexpectedPromptCount = 0;
static NSInteger gLibStartCount = 0;
static NSInteger gAppPromptCount = 0;
static CLLocationManager *gProbeManager; // the probe's own manager (observer, app-gated prompt)

static IMP gOrigAuthorizationStatus;
static IMP gOrigRequestWhenInUse;
static IMP gOrigStartUpdating;
static IMP gOrigSetDelegate;

static NSString *StatusName(CLAuthorizationStatus status) {
  switch (status) {
    case kCLAuthorizationStatusNotDetermined: return @"notDetermined";
    case kCLAuthorizationStatusRestricted: return @"restricted";
    case kCLAuthorizationStatusDenied: return @"denied";
    case kCLAuthorizationStatusAuthorizedAlways: return @"authorizedAlways";
    case kCLAuthorizationStatusAuthorizedWhenInUse: return @"authorizedWhenInUse";
  }
  return [NSString stringWithFormat:@"unknown(%d)", (int)status];
}

static CLAuthorizationStatus StatusFromName(NSString *name) {
  if ([name isEqualToString:@"restricted"]) return kCLAuthorizationStatusRestricted;
  if ([name isEqualToString:@"denied"]) return kCLAuthorizationStatusDenied;
  if ([name isEqualToString:@"authorizedAlways"]) return kCLAuthorizationStatusAuthorizedAlways;
  if ([name isEqualToString:@"authorizedWhenInUse"]) return kCLAuthorizationStatusAuthorizedWhenInUse;
  return kCLAuthorizationStatusNotDetermined;
}

static BOOL IsLibraryManager(CLLocationManager *manager) {
  id delegate = manager.delegate;
  return delegate != nil && [NSStringFromClass([delegate class]) isEqualToString:kLibraryDelegateClass];
}

static CLAuthorizationStatus RealStatus(CLLocationManager *manager) {
  return ((CLAuthorizationStatus (*)(id, SEL))gOrigAuthorizationStatus)(manager, @selector(authorizationStatus));
}

static void LogEvent(NSString *type, NSString *detail) {
  NSDictionary *event = @{
    @"t" : @([[NSDate date] timeIntervalSince1970] * 1000),
    @"type" : type,
    @"detail" : detail ?: @"",
  };
  @synchronized(gEvents) {
    [gEvents addObject:event];
    if (gEvents.count > 500) {
      [gEvents removeObjectAtIndex:0];
    }
  }
  NSLog(@"[LocationProbe] %@ %@", type, detail ?: @"");
}

static void InstallSwizzles(void) {
  Class cls = [CLLocationManager class];

  Method m = class_getInstanceMethod(cls, @selector(authorizationStatus));
  gOrigAuthorizationStatus = method_setImplementation(m, imp_implementationWithBlock(^CLAuthorizationStatus(CLLocationManager *self) {
    if (gSimEnabled && self != gProbeManager) {
      return gSimStatus;
    }
    return RealStatus(self);
  }));

  m = class_getInstanceMethod(cls, @selector(requestWhenInUseAuthorization));
  gOrigRequestWhenInUse = method_setImplementation(m, imp_implementationWithBlock(^(CLLocationManager *self) {
    if (IsLibraryManager(self)) {
      gLibPromptCount++;
      BOOL unexpected = [gStartedManagers containsObject:self];
      if (unexpected) {
        gLibUnexpectedPromptCount++;
        LogEvent(@"LIB_PROMPT_UNEXPECTED",
                 @"library called requestWhenInUseAuthorization AFTER it started updating location (issue #80)");
      } else {
        LogEvent(@"LIB_PROMPT", @"library called requestWhenInUseAuthorization");
      }
      if (gSimEnabled && !gForwardPrompts) {
        return; // simulation: no real prompt unless forwarding (demo)
      }
    } else if (self == gProbeManager) {
      gAppPromptCount++;
      LogEvent(@"APP_PROMPT", @"app called requestWhenInUseAuthorization (app-gated prompt)");
    }
    ((void (*)(id, SEL))gOrigRequestWhenInUse)(self, @selector(requestWhenInUseAuthorization));
  }));

  m = class_getInstanceMethod(cls, @selector(startUpdatingLocation));
  gOrigStartUpdating = method_setImplementation(m, imp_implementationWithBlock(^(CLLocationManager *self) {
    if (IsLibraryManager(self)) {
      gLibStartCount++;
      [gStartedManagers addObject:self];
      LogEvent(@"LIB_START", gBlockFixes ? @"library started updating location (fixes blocked by probe)"
                                         : @"library started updating location");
      if (gBlockFixes || gSimEnabled) {
        return; // keep the request pending, as if no fix can be acquired (e.g. indoors)
      }
    }
    ((void (*)(id, SEL))gOrigStartUpdating)(self, @selector(startUpdatingLocation));
  }));

  m = class_getInstanceMethod(cls, @selector(setDelegate:));
  gOrigSetDelegate = method_setImplementation(m, imp_implementationWithBlock(^(CLLocationManager *self, id delegate) {
    ((void (*)(id, SEL, id))gOrigSetDelegate)(self, @selector(setDelegate:), delegate);
    if (delegate != nil) {
      [gManagers addObject:self];
      if (IsLibraryManager(self)) {
        LogEvent(@"LIB_MANAGER", @"library created a CLLocationManager for a request");
      }
    } else {
      [gManagers removeObject:self];
      if ([gStartedManagers containsObject:self]) {
        LogEvent(@"LIB_FINISH", @"library request finished (delegate cleared)");
      }
    }
  }));
}

@interface LocationProbe : NSObject <RCTBridgeModule, CLLocationManagerDelegate>
@end

@implementation LocationProbe

RCT_EXPORT_MODULE();

// Runs at image load, before any CLLocationManager exists (RCT_EXPORT_MODULE owns +load).
__attribute__((constructor)) static void LocationProbeSetUp(void) {
  gManagers = [NSHashTable weakObjectsHashTable];
  gStartedManagers = [NSHashTable weakObjectsHashTable];
  gEvents = [NSMutableArray array];
  InstallSwizzles();
}

+ (BOOL)requiresMainQueueSetup {
  return YES;
}

- (dispatch_queue_t)methodQueue {
  return dispatch_get_main_queue();
}

- (instancetype)init {
  if (self = [super init]) {
    dispatch_async(dispatch_get_main_queue(), ^{
      if (gProbeManager == nil) {
        gProbeManager = [[CLLocationManager alloc] init];
      }
      gProbeManager.delegate = self; // observe real authorization changes
    });
  }
  return self;
}

// Real authorization changes (e.g. an "Allow Once" grant expiring), observed on the probe's own manager.
- (void)locationManagerDidChangeAuthorization:(CLLocationManager *)manager {
  LogEvent(@"REAL_STATUS", StatusName(RealStatus(manager)));
}

static BOOL LibraryHasFix(void) {
  // PR #81 adds this ivar to RNGLLocationRequest; its presence tells which native code was compiled in.
  Class cls = NSClassFromString(kLibraryDelegateClass);
  return cls != nil && class_getInstanceVariable(cls, "_authorizationRequested") != NULL;
}

RCT_EXPORT_METHOD(getState:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  NSArray *events;
  @synchronized(gEvents) {
    events = [gEvents copy];
  }
  NSInteger pending = 0;
  for (CLLocationManager *m in gManagers) {
    if (IsLibraryManager(m)) pending++;
  }
  resolve(@{
    @"simulate" : @(gSimEnabled),
    @"simStatus" : StatusName(gSimStatus),
    @"blockFixes" : @(gBlockFixes),
    @"realStatus" : gProbeManager ? StatusName(RealStatus(gProbeManager)) : @"?",
    @"accuracy" : gProbeManager.accuracyAuthorization == CLAccuracyAuthorizationFullAccuracy ? @"full" : @"reduced",
    @"libPromptCount" : @(gLibPromptCount),
    @"libUnexpectedPromptCount" : @(gLibUnexpectedPromptCount),
    @"libStartCount" : @(gLibStartCount),
    @"appPromptCount" : @(gAppPromptCount),
    @"pendingLibRequests" : @(pending),
    @"libraryHasFix" : @(LibraryHasFix()),
    @"libraryClassFound" : @(NSClassFromString(kLibraryDelegateClass) != nil),
    @"autorun" : @([[NSUserDefaults standardUserDefaults] boolForKey:@"autorun"]),
    @"demo" : @([[NSUserDefaults standardUserDefaults] boolForKey:@"demo"]),
    @"events" : events,
  });
}

RCT_EXPORT_METHOD(reset) {
  gLibPromptCount = 0;
  gLibUnexpectedPromptCount = 0;
  gLibStartCount = 0;
  gAppPromptCount = 0;
  [gStartedManagers removeAllObjects];
  @synchronized(gEvents) {
    [gEvents removeAllObjects];
  }
}

RCT_EXPORT_METHOD(configure:(NSDictionary *)options) {
  if (options[@"simulate"] != nil) gSimEnabled = [options[@"simulate"] boolValue];
  if (options[@"status"] != nil) gSimStatus = StatusFromName(options[@"status"]);
  if (options[@"blockFixes"] != nil) gBlockFixes = [options[@"blockFixes"] boolValue];
  if (options[@"forwardPrompts"] != nil) gForwardPrompts = [options[@"forwardPrompts"] boolValue];
  LogEvent(@"CONFIG", [NSString stringWithFormat:@"simulate=%d status=%@ blockFixes=%d", gSimEnabled,
                                                 StatusName(gSimStatus), gBlockFixes]);
}

// Simulation: change the (fake) status and deliver the authorization callback to every library
// manager, like Core Location does when a temporary grant expires.
RCT_EXPORT_METHOD(simulateAuthorizationChange:(NSString *)statusName) {
  gSimStatus = StatusFromName(statusName);
  LogEvent(@"SIM_STATUS", StatusName(gSimStatus));
  for (CLLocationManager *m in [gManagers allObjects]) {
    if (!IsLibraryManager(m)) continue;
    id<CLLocationManagerDelegate> delegate = m.delegate;
    if ([delegate respondsToSelector:@selector(locationManagerDidChangeAuthorization:)]) {
      [delegate locationManagerDidChangeAuthorization:m];
    }
  }
}

// Simulation: deliver a location fix to every library manager.
RCT_EXPORT_METHOD(simulateFix:(double)latitude longitude:(double)longitude) {
  CLLocation *location = [[CLLocation alloc] initWithLatitude:latitude longitude:longitude];
  LogEvent(@"SIM_FIX", [NSString stringWithFormat:@"%f,%f", latitude, longitude]);
  for (CLLocationManager *m in [gManagers allObjects]) {
    if (!IsLibraryManager(m)) continue;
    id<CLLocationManagerDelegate> delegate = m.delegate;
    if ([delegate respondsToSelector:@selector(locationManager:didUpdateLocations:)]) {
      [delegate locationManager:m didUpdateLocations:@[ location ]];
    }
  }
}

// The app's own, gated permission request (real prompt).
RCT_EXPORT_METHOD(requestPermission) {
  [gProbeManager requestWhenInUseAuthorization];
}

RCT_EXPORT_METHOD(log:(NSString *)type detail:(NSString *)detail) {
  LogEvent(type, detail);
}

// Writes the automated result where scripts/verify-sim.sh can read it.
RCT_EXPORT_METHOD(writeResult:(NSString *)json) {
  NSURL *dir = [[NSFileManager defaultManager] URLsForDirectory:NSDocumentDirectory inDomains:NSUserDomainMask].firstObject;
  NSURL *file = [dir URLByAppendingPathComponent:@"repro-result.json"];
  [json writeToURL:file atomically:YES encoding:NSUTF8StringEncoding error:nil];
  NSLog(@"[LocationProbe] RESULT %@", json);
}

@end
