CLASS zcx_td_error DEFINITION PUBLIC INHERITING FROM cx_static_check CREATE PUBLIC.
  PUBLIC SECTION.
    DATA code TYPE string READ-ONLY.
    DATA detail TYPE string READ-ONLY.
    METHODS constructor IMPORTING error_code TYPE string error_text TYPE string.
ENDCLASS.
CLASS zcx_td_error IMPLEMENTATION.
  METHOD constructor.
    super->constructor( ).
    code = error_code.
    detail = error_text.
  ENDMETHOD.
ENDCLASS.
