"""Constants shared by the isolated, anonymous demo request scope.

The demo is a separate API surface: protected demo paths are mounted under
``/demo/operator`` and ``/demo/resident``, require an opaque browser session,
and always resolve to a disposable copy of the verified demo seed. Keeping the
names in one small module lets authorization helpers recognize the scoped
resident without importing the session machinery.
"""

DEMO_COOKIE = "haven_demo_session"
DEMO_MUTATION_HEADER = "X-Haven-Demo"
DEMO_RESIDENT_USER_ID = "demo_resident"
DEMO_OPERATOR_USER_ID = "demo_operator"
DEMO_RESIDENT_FAMILY_ID = "family_0062"
DEMO_PREFIX = "/api/demo/"
DEMO_SESSION_PATH = "/api/demo/session"
DEMO_RESET_PATH = "/api/demo/session/reset"
DEMO_OPERATOR_PREFIX = "/api/demo/operator/"
DEMO_RESIDENT_PREFIX = "/api/demo/resident/"
