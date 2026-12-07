FUNCTION z_td_api.
*" Remote-enabled. All parameters PASS BY VALUE.
*" IMPORTING VALUE(IV_OPERATION) TYPE STRING
*"           VALUE(IV_REQUEST) TYPE TRKORR OPTIONAL
*"           VALUE(IV_TARGET) TYPE STRING OPTIONAL
*"           VALUE(IV_OPERATION_ID) TYPE STRING OPTIONAL
*"           VALUE(IV_FORCE) TYPE CHAR1 OPTIONAL
*"           VALUE(IV_REASON) TYPE STRING OPTIONAL
*"           VALUE(IV_ACTOR) TYPE STRING OPTIONAL
*" EXPORTING VALUE(EV_JSON) TYPE STRING
  ev_json = zcl_td_gateway=>dispatch(
    iv_operation = iv_operation iv_request = iv_request iv_target = iv_target
    iv_operation_id = iv_operation_id iv_force = iv_force iv_reason = iv_reason iv_actor = iv_actor ).
ENDFUNCTION.
